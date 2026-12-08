use std::path::PathBuf;

use serde_json::{json, Value};

use crate::error::{AgentError, AgentResult};
use crate::util;
use crate::AppState;

fn engine(params: &Value) -> AgentResult<String> {
    match params
        .get("engine")
        .and_then(|v| v.as_str())
        .unwrap_or("postgres")
    {
        "postgres" | "mysql" => Ok(params
            .get("engine")
            .and_then(|v| v.as_str())
            .unwrap_or("postgres")
            .to_string()),
        _ => Err(AgentError::bad_request(
            "invalid_engine",
            "Database engine must be postgres or mysql",
        )),
    }
}

async fn psql(sql: &str) -> AgentResult<String> {
    let out = util::run(
        "runuser",
        [
            "-u",
            "postgres",
            "--",
            "psql",
            "-v",
            "ON_ERROR_STOP=1",
            "-qAt",
            "-c",
            sql,
        ],
    )
    .await?;
    if !out.status.success() {
        let msg = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stderr),
            String::from_utf8_lossy(&out.stdout)
        );
        return Err(AgentError::bad_request(
            "database_error",
            util::truncate(msg.trim(), 900),
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

async fn mysql(sql: &str) -> AgentResult<String> {
    let out = util::run(
        "mysql",
        ["--protocol=socket", "-uroot", "-N", "-B", "-e", sql],
    )
    .await?;
    if !out.status.success() {
        return Err(AgentError::bad_request(
            "database_error",
            util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 900),
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn require_engine(engine: &str) -> AgentResult<()> {
    match engine {
        "postgres" if util::command_exists("psql") => Ok(()),
        "mysql" if util::command_exists("mysql") => Ok(()),
        "postgres" => Err(AgentError::unsupported(
            "PostgreSQL is not installed on this node",
        )),
        "mysql" => Err(AgentError::unsupported(
            "MySQL/MariaDB is not installed on this node",
        )),
        _ => Err(AgentError::bad_request(
            "invalid_engine",
            "Unsupported database engine",
        )),
    }
}

fn mysql_ident(value: &str) -> AgentResult<String> {
    let ident = value.trim();
    if ident.is_empty()
        || ident.len() > 64
        || !ident.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err(AgentError::bad_request(
            "invalid_identifier",
            "Database identifier is invalid",
        ));
    }
    Ok(format!("`{ident}`"))
}

fn reserved_role(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "postgres"
            | "root"
            | "mysql"
            | "mariadb"
            | "admin"
            | "mysql.sys"
            | "mariadb.sys"
            | "mysql.session"
            | "replication"
            | "bpanel"
    )
}

pub async fn create(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let engine = engine(&params)?;
    require_engine(&engine)?;
    let name = util::str_param(&params, "name")?;
    let user = util::str_param(&params, "user")?;
    if reserved_role(&user) {
        return Err(AgentError::forbidden(
            "System database roles cannot be modified through the panel",
        ));
    }
    let password = util::validate_db_password(&util::str_param(&params, "password")?)?;
    let db = util::quote_ident(&name)?;
    let role = util::quote_ident(&user)?;
    let pass = util::quote_literal(&password);
    match engine.as_str() {
        "postgres" => {
            let role_exists = psql(&format!(
                "SELECT 1 FROM pg_roles WHERE rolname = {}",
                util::quote_literal(&user)
            ))
            .await?;
            if role_exists.trim() == "1" {
                psql(&format!("ALTER ROLE {role} WITH LOGIN PASSWORD {pass}")).await?;
            } else {
                psql(&format!("CREATE ROLE {role} WITH LOGIN PASSWORD {pass}")).await?;
            }
            let db_exists = psql(&format!(
                "SELECT 1 FROM pg_database WHERE datname = {}",
                util::quote_literal(&name)
            ))
            .await?;
            if db_exists.trim() != "1" {
                psql(&format!(
                    "CREATE DATABASE {db} OWNER {role} ENCODING 'UTF8' TEMPLATE template0"
                ))
                .await?;
            }
            psql(&format!("GRANT ALL PRIVILEGES ON DATABASE {db} TO {role}")).await?;
            psql(&format!("ALTER DATABASE {db} OWNER TO {role}")).await?;
        }
        "mysql" => {
            let db = mysql_ident(&name)?;
            let user_sql = util::quote_literal(&user);
            mysql(&format!(
                "CREATE DATABASE IF NOT EXISTS {db} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; \
                 CREATE USER IF NOT EXISTS {user_sql}@'localhost' IDENTIFIED BY {pass}; \
                 ALTER USER {user_sql}@'localhost' IDENTIFIED BY {pass}; \
                 GRANT ALL PRIVILEGES ON {db}.* TO {user_sql}@'localhost'; FLUSH PRIVILEGES;"
            )).await?;
        }
        _ => unreachable!(),
    }
    Ok(json!({ "engine": engine, "name": name, "user": user, "created": true }))
}

pub async fn delete(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let engine = engine(&params)?;
    require_engine(&engine)?;
    let name = util::str_param(&params, "name")?;
    let user = util::str_param(&params, "user")?;
    if reserved_role(&user) {
        return Err(AgentError::forbidden(
            "System database roles cannot be modified through the panel",
        ));
    }
    let db = util::quote_ident(&name)?;
    let role = util::quote_ident(&user)?;
    match engine.as_str() {
        "postgres" => {
            psql(&format!("DROP DATABASE IF EXISTS {db} WITH (FORCE)")).await?;
            psql(&format!("DROP ROLE IF EXISTS {role}")).await.ok();
        }
        "mysql" => {
            let db = mysql_ident(&name)?;
            mysql(&format!(
                "DROP DATABASE IF EXISTS {db}; DROP USER IF EXISTS {}@'localhost';",
                util::quote_literal(&user)
            ))
            .await?;
        }
        _ => unreachable!(),
    }
    Ok(json!({ "deleted": true, "name": name }))
}

pub async fn password(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let engine = engine(&params)?;
    require_engine(&engine)?;
    let user = util::str_param(&params, "user")?;
    if reserved_role(&user) {
        return Err(AgentError::forbidden(
            "System database roles cannot be modified through the panel",
        ));
    }
    let password = util::validate_db_password(&util::str_param(&params, "password")?)?;
    let role = util::quote_ident(&user)?;
    let pass = util::quote_literal(&password);
    match engine.as_str() {
        "postgres" => {
            psql(&format!("ALTER ROLE {role} WITH LOGIN PASSWORD {pass}")).await?;
        }
        "mysql" => {
            mysql(&format!(
                "ALTER USER {}@'localhost' IDENTIFIED BY {pass}; FLUSH PRIVILEGES;",
                util::quote_literal(&user)
            ))
            .await?;
        }
        _ => unreachable!(),
    }
    Ok(json!({ "updated": true, "user": user }))
}

pub async fn list(_state: &AppState, params: Value) -> AgentResult<Value> {
    let engine = engine(&params)?;
    require_engine(&engine)?;
    let mut items = Vec::new();
    match engine.as_str() {
        "postgres" => {
            let out = psql("SELECT datname, pg_database_size(datname), pg_get_userbyid(datdba) FROM pg_database WHERE datistemplate = false ORDER BY datname").await?;
            for line in out.lines() {
                let cols: Vec<&str> = line.split('|').collect();
                if cols.len() >= 3 {
                    items.push(json!({ "name": cols[0], "size_bytes": cols[1].parse::<u64>().unwrap_or(0), "owner": cols[2] }));
                }
            }
            let users = psql("SELECT rolname FROM pg_roles WHERE rolcanlogin AND rolname NOT IN ('postgres','root') ORDER BY rolname").await?;
            return Ok(
                json!({ "engine": engine, "items": items, "users": users.lines().filter(|l| !l.is_empty()).collect::<Vec<_>>() }),
            );
        }
        "mysql" => {
            let out = mysql("SELECT table_schema, COALESCE(SUM(data_length+index_length),0) FROM information_schema.tables WHERE table_schema NOT IN ('mysql','information_schema','performance_schema','sys') GROUP BY table_schema").await?;
            for line in out.lines() {
                let cols: Vec<&str> = line.split('\t').collect();
                if cols.len() >= 2 {
                    items.push(json!({ "name": cols[0], "size_bytes": cols[1].parse::<u64>().unwrap_or(0), "owner": "" }));
                }
            }
            let users = mysql("SELECT user FROM mysql.user WHERE user NOT IN ('root','mysql.sys','mysql.session','mariadb.sys')").await.unwrap_or_default();
            return Ok(
                json!({ "engine": engine, "items": items, "users": users.lines().filter(|l| !l.is_empty()).collect::<Vec<_>>() }),
            );
        }
        _ => unreachable!(),
    }
}

pub async fn dump(state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let engine = engine(&params)?;
    require_engine(&engine)?;
    let name = util::str_param(&params, "name")?;
    let db = util::quote_ident(&name)?;
    let dir = state.config.backup_dir.join("dbdumps");
    tokio::fs::create_dir_all(&dir).await?;
    let file = dir.join(format!(
        "{}-{}.{}",
        name,
        chrono::Utc::now().format("%Y%m%d%H%M%S"),
        if engine == "postgres" { "dump" } else { "sql" }
    ));
    match engine.as_str() {
        "postgres" => {
            let out = util::run(
                "runuser",
                [
                    "-u",
                    "postgres",
                    "--",
                    "pg_dump",
                    "-Fc",
                    "-f",
                    file.to_string_lossy().as_ref(),
                    name.as_str(),
                ],
            )
            .await?;
            if !out.status.success() {
                return Err(AgentError::internal(format!(
                    "pg_dump failed: {}",
                    util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 600)
                )));
            }
        }
        "mysql" => {
            let out = util::run(
                "mysqldump",
                [
                    "--single-transaction",
                    "--quick",
                    "--routines",
                    "--triggers",
                    "--result-file",
                    file.to_string_lossy().as_ref(),
                    name.as_str(),
                ],
            )
            .await?;
            if !out.status.success() {
                return Err(AgentError::internal(format!(
                    "mysqldump failed: {}",
                    util::truncate(String::from_utf8_lossy(&out.stderr).trim(), 600)
                )));
            }
        }
        _ => unreachable!(),
    }
    let _ = db;
    let size = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
    Ok(json!({ "path": file, "size_bytes": size, "engine": engine, "name": name }))
}

fn shell_word(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

pub async fn optimize(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let engine = engine(&params)?;
    let name = util::str_param(&params, "name")?;
    match engine.as_str() {
        "postgres" => {
            let db = util::quote_ident(&name)?;
            let out = util::run(
                "runuser",
                [
                    "-u",
                    "postgres",
                    "--",
                    "psql",
                    "-d",
                    name.as_str(),
                    "-c",
                    &format!("VACUUM (ANALYZE) {db}"),
                ],
            )
            .await?;
            if !out.status.success() {
                return Err(AgentError::internal("VACUUM failed"));
            }
        }
        "mysql" => {
            let out = util::run("mysqlcheck", ["-o", &name]).await?;
            if !out.status.success() {
                return Err(AgentError::internal("mysqlcheck failed"));
            }
        }
        _ => unreachable!(),
    }
    Ok(json!({ "optimized": true, "name": name }))
}

pub async fn user_create(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let engine = engine(&params)?;
    require_engine(&engine)?;
    let database = util::str_param(&params, "database")?;
    let user = util::str_param(&params, "user")?;
    if reserved_role(&user) {
        return Err(AgentError::forbidden(
            "System database roles cannot be modified through the panel",
        ));
    }
    let password = util::validate_db_password(&util::str_param(&params, "password")?)?;
    let level = params
        .get("privileges")
        .and_then(|v| v.as_str())
        .unwrap_or("readwrite");
    if !["all", "readwrite", "readonly"].contains(&level) {
        return Err(AgentError::bad_request(
            "invalid_privileges",
            "Privileges must be all, readwrite or readonly",
        ));
    }
    let host = params
        .get("host")
        .and_then(|v| v.as_str())
        .unwrap_or("localhost")
        .trim()
        .to_string();
    if !host
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || ".:%_-".contains(c))
    {
        return Err(AgentError::bad_request("invalid_host", "Host is invalid"));
    }
    let pass = util::quote_literal(&password);
    match engine.as_str() {
        "postgres" => {
            let role = util::quote_ident(&user)?;
            let db = util::quote_ident(&database)?;
            let exists = psql(&format!(
                "SELECT 1 FROM pg_roles WHERE rolname = {}",
                util::quote_literal(&user)
            ))
            .await?;
            if exists.trim() == "1" {
                psql(&format!("ALTER ROLE {role} WITH LOGIN PASSWORD {pass}")).await?;
            } else {
                psql(&format!("CREATE ROLE {role} WITH LOGIN PASSWORD {pass}")).await?;
            }
            psql(&format!("GRANT CONNECT, TEMP ON DATABASE {db} TO {role}")).await?;
            psql(&format!("GRANT USAGE ON SCHEMA public TO {role}")).await?;
            let table_privs = if level == "readonly" {
                "SELECT"
            } else {
                "SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER"
            };
            psql(&format!(
                "GRANT {table_privs} ON ALL TABLES IN SCHEMA public TO {role}"
            ))
            .await?;
            psql(&format!(
                "GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO {role}"
            ))
            .await?;
            let owner = psql(&format!(
                "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = {}",
                util::quote_literal(&database)
            ))
            .await?;
            let owner = owner.trim();
            if !owner.is_empty() {
                let owner_ident = util::quote_ident(owner)?;
                let seq = if level == "readonly" {
                    "SELECT"
                } else {
                    "SELECT,USAGE,UPDATE"
                };
                psql(&format!("ALTER DEFAULT PRIVILEGES FOR ROLE {owner_ident} IN SCHEMA public GRANT {table_privs} ON TABLES TO {role}")).await.ok();
                psql(&format!("ALTER DEFAULT PRIVILEGES FOR ROLE {owner_ident} IN SCHEMA public GRANT {seq} ON SEQUENCES TO {role}")).await.ok();
            }
        }
        "mysql" => {
            let user_sql = util::quote_literal(&user);
            let host_sql = util::quote_literal(&host);
            let db = mysql_ident(&database)?;
            let grant = if level == "readonly" {
                "SELECT"
            } else if level == "readwrite" {
                "SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, INDEX, ALTER, CREATE TEMPORARY TABLES, LOCK TABLES"
            } else {
                "ALL PRIVILEGES"
            };
            mysql(&format!(
                "CREATE USER IF NOT EXISTS {user_sql}@{host_sql} IDENTIFIED BY {pass}; \
                 ALTER USER {user_sql}@{host_sql} IDENTIFIED BY {pass}; \
                 GRANT {grant} ON {db}.* TO {user_sql}@{host_sql}; FLUSH PRIVILEGES;"
            ))
            .await?;
        }
        _ => unreachable!(),
    }
    Ok(
        json!({ "created": true, "database": database, "user": user, "host": host, "privileges": level }),
    )
}

pub async fn user_delete(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let engine = engine(&params)?;
    require_engine(&engine)?;
    let user = util::str_param(&params, "user")?;
    if reserved_role(&user) {
        return Err(AgentError::forbidden(
            "System database roles cannot be modified through the panel",
        ));
    }
    let host = params
        .get("host")
        .and_then(|v| v.as_str())
        .unwrap_or("localhost")
        .trim()
        .to_string();
    match engine.as_str() {
        "postgres" => {
            let role = util::quote_ident(&user)?;
            psql(&format!("REASSIGN OWNED BY {role} TO postgres"))
                .await
                .ok();
            psql(&format!("DROP ROLE IF EXISTS {role}")).await?;
        }
        "mysql" => {
            mysql(&format!(
                "DROP USER IF EXISTS {}@{}; FLUSH PRIVILEGES;",
                util::quote_literal(&user),
                util::quote_literal(&host)
            ))
            .await?;
        }
        _ => unreachable!(),
    }
    Ok(json!({ "deleted": true, "user": user }))
}

fn pg_hba_path() -> AgentResult<std::path::PathBuf> {
    for base in ["/etc/postgresql", "/var/lib/pgsql"] {
        if let Ok(entries) = std::fs::read_dir(base) {
            for entry in entries.flatten() {
                let candidate = entry.path().join("main").join("pg_hba.conf");
                if candidate.exists() {
                    return Ok(candidate);
                }
            }
        }
    }
    Err(AgentError::unsupported(
        "PostgreSQL pg_hba.conf was not found on this node",
    ))
}

pub async fn remote_add(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let engine = engine(&params)?;
    require_engine(&engine)?;
    let database = util::str_param(&params, "database")?;
    let user = util::str_param(&params, "user")?;
    if reserved_role(&user) {
        return Err(AgentError::forbidden(
            "System database roles cannot be modified through the panel",
        ));
    }
    let host = util::str_param(&params, "host")?;
    // These values are written into pg_hba.conf one line per rule: a newline
    // would let a tenant add `host all all 0.0.0.0/0 trust`.
    let ident_ok = |value: &str| {
        !value.is_empty()
            && value.len() <= 64
            && value
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    };
    if !ident_ok(&database) || !ident_ok(&user) {
        return Err(AgentError::bad_request(
            "invalid_identifier",
            "Database and user names must be plain identifiers",
        ));
    }
    match engine.as_str() {
        "postgres" => {
            let ip: std::net::IpAddr = host.parse().map_err(|_| {
                AgentError::bad_request(
                    "invalid_host",
                    "Remote host must be an IPv4 or IPv6 address",
                )
            })?;
            let cidr = match ip {
                std::net::IpAddr::V4(_) => format!("{ip}/32"),
                std::net::IpAddr::V6(_) => format!("{ip}/128"),
            };
            let path = pg_hba_path()?;
            let raw = tokio::fs::read_to_string(&path)
                .await
                .map_err(util::friendly_io)?;
            let marker = format!("# BPanel remote {} {} {}", database, user, host);
            if raw.contains(&marker) {
                return Ok(
                    json!({ "added": true, "engine": engine, "host": host, "already": true }),
                );
            }
            let entry = format!("\n{marker}\nhost {database} {user} {cidr} scram-sha-256\n");
            let mut next = raw;
            if !next.ends_with('\n') {
                next.push('\n');
            }
            next.push_str(&entry);
            util::write_atomic(&path, next.as_bytes(), 0o640).await?;
            let _ = util::run(
                "runuser",
                [
                    "-u",
                    "postgres",
                    "--",
                    "psql",
                    "-qAt",
                    "-c",
                    "SELECT pg_reload_conf()",
                ],
            )
            .await;
        }
        "mysql" => {
            let ip: std::net::IpAddr = host.parse().map_err(|_| {
                AgentError::bad_request(
                    "invalid_host",
                    "Remote host must be an IPv4 or IPv6 address",
                )
            })?;
            let password = util::validate_db_password(&util::str_param(&params, "password")?)?;
            let user_sql = util::quote_literal(&user);
            let host_sql = util::quote_literal(&ip.to_string());
            let pass = util::quote_literal(&password);
            let db = mysql_ident(&database)?;
            mysql(&format!(
                "CREATE USER IF NOT EXISTS {user_sql}@{host_sql} IDENTIFIED BY {pass}; \
                 ALTER USER {user_sql}@{host_sql} IDENTIFIED BY {pass}; \
                 GRANT ALL PRIVILEGES ON {db}.* TO {user_sql}@{host_sql}; FLUSH PRIVILEGES;"
            ))
            .await?;
        }
        _ => unreachable!(),
    }
    Ok(json!({ "added": true, "engine": engine, "host": host }))
}

pub async fn remote_remove(_state: &AppState, params: Value) -> AgentResult<Value> {
    util::require_root()?;
    let engine = engine(&params)?;
    require_engine(&engine)?;
    let database = util::str_param(&params, "database")?;
    let user = util::str_param(&params, "user")?;
    if reserved_role(&user) {
        return Err(AgentError::forbidden(
            "System database roles cannot be modified through the panel",
        ));
    }
    let host = util::str_param(&params, "host")?;
    match engine.as_str() {
        "postgres" => {
            let path = pg_hba_path()?;
            let raw = tokio::fs::read_to_string(&path)
                .await
                .map_err(util::friendly_io)?;
            let marker = format!("# BPanel remote {} {} {}", database, user, host);
            let mut out: Vec<&str> = Vec::new();
            let mut skip = 0;
            for line in raw.lines() {
                if skip > 0 {
                    skip -= 1;
                    continue;
                }
                if line.trim() == marker {
                    skip = 1;
                    continue;
                }
                out.push(line);
            }
            util::write_atomic(&path, (out.join("\n") + "\n").as_bytes(), 0o640).await?;
            let _ = util::run(
                "runuser",
                [
                    "-u",
                    "postgres",
                    "--",
                    "psql",
                    "-qAt",
                    "-c",
                    "SELECT pg_reload_conf()",
                ],
            )
            .await;
        }
        "mysql" => {
            mysql(&format!(
                "DROP USER IF EXISTS {}@{}; FLUSH PRIVILEGES;",
                util::quote_literal(&user),
                util::quote_literal(&host)
            ))
            .await?;
        }
        _ => unreachable!(),
    }
    Ok(json!({ "removed": true, "engine": engine, "host": host }))
}

pub async fn dump_path(state: &AppState, filename: &str) -> AgentResult<PathBuf> {
    let dir = state.config.backup_dir.join("dbdumps");
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return Err(AgentError::not_found("Database dump not found"));
    }
    Ok(candidate)
}
