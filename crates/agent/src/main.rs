use std::{
    collections::HashMap,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
};

use anyhow::{bail, Context, Result};
use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use clap::{Parser, Subcommand};
use serde_json::{json, Value};
use tower_http::{limit::RequestBodyLimitLayer, trace::TraceLayer};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

mod auth;
mod config;
mod error;
mod ops;
mod util;

use config::Config;
use error::AgentError;

pub struct AppState {
    pub config: Config,
    pub nonces: Mutex<HashMap<String, i64>>,
    pub started: std::time::Instant,
}

#[derive(Parser)]
#[command(name = "bpanel-agent", version, about = "BPanel node agent")]
struct Cli {
    /// Path to agent.toml
    #[arg(long, global = true, env = "BPANEL_CONFIG")]
    config: Option<PathBuf>,
    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Subcommand)]
enum Commands {
    /// Run the agent server
    Serve,
    /// Print diagnostics about this node
    Doctor,
    /// Print version
    Version,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::registry()
        .with(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("bpanel_agent=info,tower_http=warn")),
        )
        .with(
            tracing_subscriber::fmt::layer()
                .compact()
                .with_target(false),
        )
        .init();

    let cli = Cli::parse();
    match cli.command.unwrap_or(Commands::Serve) {
        Commands::Serve => serve(cli.config).await,
        Commands::Doctor => {
            let cfg = Config::load(cli.config.as_deref())?;
            println!("BPanel agent {}", env!("CARGO_PKG_VERSION"));
            println!(
                "node id:      {}",
                if cfg.node_id.is_empty() {
                    "(unset)"
                } else {
                    &cfg.node_id
                }
            );
            println!("bind:         {}", cfg.bind);
            println!("state dir:    {}", cfg.state_dir.display());
            println!("home root:    {}", cfg.home_root.display());
            println!("backup dir:   {}", cfg.backup_dir.display());
            println!("run as root:  {}", nix::unistd::Uid::effective().is_root());
            for (name, present) in ops::capabilities().await {
                println!(
                    "{name:<12} {}",
                    if present { "available" } else { "missing" }
                );
            }
            Ok(())
        }
        Commands::Version => {
            println!("bpanel-agent {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
    }
}

async fn serve(config_path: Option<PathBuf>) -> Result<()> {
    let config = Config::load(config_path.as_deref())?;
    if config.node_id.trim().is_empty() || config.secret.len() < 24 {
        bail!("node_id and a secret of at least 24 characters are required (see /etc/bpanel/agent.toml)");
    }
    if !nix::unistd::Uid::effective().is_root() {
        tracing::warn!("agent is not running as root; privileged operations will fail");
    }
    let web_server = config.web_server.to_ascii_lowercase();
    let use_ols = matches!(
        web_server.as_str(),
        "openlitespeed" | "ols" | "nginx-ols" | "hybrid" | "ols-proxy"
    );
    let use_ols_direct = matches!(web_server.as_str(), "openlitespeed" | "ols");
    let use_ols_proxy = matches!(web_server.as_str(), "nginx-ols" | "hybrid" | "ols-proxy");
    if !use_ols_direct {
        if let Err(err) = ops::sites::ensure_default_https().await {
            tracing::warn!("could not install the default HTTPS vhost: {err}");
        }
    }
    let addr: SocketAddr = config.bind.parse().context("invalid bind address")?;
    let state = Arc::new(AppState {
        config: config.clone(),
        nonces: Mutex::new(HashMap::new()),
        started: std::time::Instant::now(),
    });
    if use_ols {
        if let Err(err) = ops::ols::ensure_default(&state).await {
            tracing::warn!("could not initialize OpenLiteSpeed sites: {err}");
        }
    }
    if use_ols_proxy {
        if let Err(err) = ops::sites::sync_proxy_vhosts(&state).await {
            tracing::warn!("could not initialize the nginx OpenLiteSpeed edge: {err}");
        }
    }
    if use_ols {
        // Plugins and uploads can write `.htaccess` without going through the
        // panel, so poll the files and recompile when something changed.
        let sync_state = state.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(std::time::Duration::from_secs(60));
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                ticker.tick().await;
                match ops::htaccess_apply::sync_changed(&sync_state).await {
                    Ok(changed) if !changed.is_empty() => {
                        tracing::info!(count = changed.len(), "recompiled .htaccess plans");
                    }
                    Ok(_) => {}
                    Err(err) => tracing::warn!("htaccess sync failed: {err}"),
                }
            }
        });
    }

    let app = Router::new()
        .route("/v1/op", post(op_handler))
        .route("/v1/upload", post(upload_handler))
        .route("/v1/download", post(download_handler))
        .route("/v1/ping", post(ping_handler))
        .layer(DefaultBodyLimit::disable())
        .layer(RequestBodyLimitLayer::new(512 * 1024 * 1024))
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    tracing::info!(%addr, node = %config.node_id, "BPanel agent listening");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .context("failed to bind agent port")?;
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    tracing::info!("shutting down");
}

async fn ping_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AgentError> {
    auth::verify(&state, &headers, &body)?;
    Ok(Json(json!({ "ok": true, "data": {
        "version": env!("CARGO_PKG_VERSION"),
        "uptime_seconds": state.started.elapsed().as_secs(),
        "node_id": state.config.node_id,
    }})))
}

async fn op_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AgentError> {
    auth::verify(&state, &headers, &body)?;
    let req: ops::OpRequest = serde_json::from_slice(&body)
        .map_err(|e| AgentError::bad_request("invalid_json", format!("Invalid JSON body: {e}")))?;
    if req.op.len() > 80 {
        return Err(AgentError::bad_request(
            "invalid_op",
            "Operation name is too long",
        ));
    }
    let started = std::time::Instant::now();
    let result = ops::dispatch(&state, &req.op, req.params).await;
    match result {
        Ok(data) => {
            tracing::info!(op = %req.op, ms = started.elapsed().as_millis(), "op ok");
            Ok(Json(json!({ "ok": true, "data": data })))
        }
        Err(err) => {
            tracing::warn!(op = %req.op, ms = started.elapsed().as_millis(), code = %err.code, "op failed: {}", err.message);
            Err(err)
        }
    }
}

async fn upload_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AgentError> {
    let username = auth::header(&headers, "x-bpanel-username")?;
    let remote_encoded = auth::header(&headers, "x-bpanel-path")?;
    let overwrite_header =
        auth::header(&headers, "x-bpanel-overwrite").unwrap_or_else(|_| "0".into());
    auth::verify_upload(
        &state,
        &headers,
        &body,
        &username,
        &remote_encoded,
        &overwrite_header,
    )?;
    let remote_path = urlencoding::decode(&remote_encoded)
        .map(|c| c.to_string())
        .map_err(|_| AgentError::bad_request("invalid_path", "Path encoding is invalid"))?;
    let overwrite = overwrite_header == "1";
    let data =
        ops::files::upload(&state, &username, &remote_path, body.to_vec(), overwrite).await?;
    Ok(Json(json!({ "ok": true, "data": data })))
}

#[derive(serde::Deserialize)]
struct DownloadRequest {
    username: String,
    path: String,
}

async fn download_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AgentError> {
    auth::verify(&state, &headers, &body)?;
    let req: DownloadRequest = serde_json::from_slice(&body)
        .map_err(|_| AgentError::bad_request("invalid_json", "Invalid download request"))?;
    let (data, mime) = ops::files::download(&state, &req.username, &req.path).await?;
    let filename = req
        .path
        .rsplit('/')
        .next()
        .unwrap_or("download")
        .replace(['"', '\\', '\r', '\n'], "_");
    let mut response = Response::new(Body::from(data));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_str(&mime)
            .unwrap_or(header::HeaderValue::from_static("application/octet-stream")),
    );
    response.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        header::HeaderValue::from_str(&format!("attachment; filename=\"{filename}\""))
            .unwrap_or(header::HeaderValue::from_static("attachment")),
    );
    Ok(response)
}

impl IntoResponse for AgentError {
    fn into_response(self) -> axum::response::Response {
        let status = StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let body = Json(
            json!({ "ok": false, "error": { "code": self.code, "message": self.message, "details": self.details } }),
        );
        (status, body).into_response()
    }
}
