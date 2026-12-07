# `.htaccess` compatibility layer

BPanel must give customers the same `.htaccess` behaviour they get from an Apache
shared-hosting stack, without running Apache and without weakening tenant
isolation. OpenLiteSpeed only understands `mod_rewrite` inside `.htaccess`; every
other directive (`Require`, `Deny`, `Header`, `ExpiresByType`, `ErrorDocument`,
`php_value`, …) is **silently ignored**. Silently ignoring an access-control
directive is a security bug, so BPanel compiles `.htaccess` itself and never
relies on `autoLoadHtaccess`.

## Pipeline

1. **Discover** — walk the document root (max depth 8, max 200 files, 128 KB per
   file, no symlinked directories) and collect every `.htaccess`.
2. **Parse** — tokenise Apache syntax into an AST with line numbers: directives,
   `<IfModule>`, `<Files>`, `<FilesMatch>`, `<Directory>`, `<Limit>`,
   `<LimitExcept>`. Sections that Apache forbids in `.htaccess`
   (`<VirtualHost>`, `<Location>`, `<Proxy>`, `<If>`, `<Else>`) are rejected.
3. **Classify** — every directive is `Translate`, `Approximate`, `Ignore` (benign
   no-op with a warning) or `Reject` (hard error). Directives that affect
   authorisation are never downgraded to `Ignore`.
4. **Merge** — Apache applies the `.htaccess` chain from the document root down
   to the requested directory. OLS contexts do not inherit, so the compiler
   materialises a **fully merged context per directory** that owns a `.htaccess`
   file. Requests to deeper paths match the most specific context and therefore
   see the same effective configuration Apache would compute.
5. **Render** — emit native OLS config: vhost-level `rewrite`, `errorPage`,
   `index`, `realm`, `expires`, `addDefaultCharset`; context-level `rewrite`,
   `extraHeaders`, `expires`, `accessControl`, `required`/`authName`/`realm`,
   `phpIniOverride`, `allowBrowse`, `autoIndex`.
6. **Apply** — write the vhost atomically, keep the previous file for rollback,
   reload OLS; on failure restore and report.
7. **Report** — persist the compiled plan plus diagnostics to
   `/var/lib/bpanel/htaccess/<domain>.json` so the API/UI can show exactly what
   was applied and what was refused.

`autoLoadHtaccess` is set to `0` for every generated vhost. If a file cannot be
compiled, the site keeps its last good plan and the diagnostics surface in the
panel instead of the directive being silently dropped.

## Per-directory rewrite semantics

Apache per-directory rewriting matches the path **relative to the directory**
(no leading slash) and resolves relative substitutions against `RewriteBase`, or
against the directory itself. OLS matches the URI **with** a leading slash. The
compiler therefore:

- prefixes every `RewriteRule`/`RewriteCond` pattern with the directory URI
  (`^foo` in `/blog/` becomes `^/blog/foo`, `^` becomes `^/blog/`),
- resolves `RewriteBase` (unsupported by OLS) into absolute substitutions,
- rewrites relative substitutions to absolute URIs under the directory,
- keeps `%{REQUEST_FILENAME}`, `%{REQUEST_URI}`, `%{QUERY_STRING}`, `%{HTTPS}`,
  `%{HTTP_HOST}`, `%{REMOTE_ADDR}`, `%{REQUEST_METHOD}`, `%{HTTP_USER_AGENT}`,
  `%{SERVER_PORT}` and the `-f`/`-d`/`-s`/`-l`/`-x`/`-e` test flags intact,
- preserves flags `L, END, NC, QSA, NE, F, G, R[=code], C, S, T, B, N` and drops
  `P`/`PROXY` (SSRF) and `E`/`ENV` (cross-request environment injection) with a
  hard error.

## Directive matrix

| Directive | Result |
| --- | --- |
| `RewriteEngine`, `RewriteBase`, `RewriteCond`, `RewriteRule` | Translate (per-directory rewrite) |
| `Options -Indexes` / `+Indexes` | Translate to `autoIndex` |
| `Options -MultiViews`, `-FollowSymLinks`, `+FollowSymLinks` | Ignore with warning (OLS cannot honour them per-directory; symlinks stay disabled for tenant safety) |
| `Options +ExecCGI`, `+Includes`, `IncludesNOEXEC` | Reject (code execution outside PHP) |
| `DirectoryIndex` | Translate to `index.indexFiles` (vhost level; warning when set below the document root) |
| `ErrorDocument <code> /path` | Translate to `errorPage` (vhost level; warning below the document root) |
| `ErrorDocument <code> <url>` | Translate to `errorPage` with an absolute URL |
| `Header set/append/merge/unset` (unconditional, `always` allowed) | Translate to `extraHeaders` |
| `Header … env=…`, `Header edit`, `RequestHeader` | Reject (no per-request conditional headers in OLS) |
| `ExpiresActive On/Off`, `ExpiresByType`, `ExpiresDefault` | Translate to `enableExpires`/`expiresByType`/`expiresDefault`; `A<n>`/`M<n>` converted |
| `AddType`, `AddCharset`, `AddEncoding` | Translate to a regex context with `extraHeaders Content-Type`/`Content-Encoding` |
| `AddDefaultCharset` | Translate to vhost `addDefaultCharset` |
| `AddHandler`, `SetHandler`, `RemoveHandler`, `ForceType` | Reject (handler changes can execute code or break PHP) |
| `AuthType Basic`, `AuthName`, `AuthUserFile`, `AuthGroupFile`, `Require valid-user/user/group` | Translate to OLS `realm` + context `required`/`authName`; `AuthUserFile` must resolve inside the account home |
| `AuthType Digest`, `Require` with `expr`/`env`/`host` providers | Reject |
| `Order`/`Allow`/`Deny`, `Require all granted/denied`, `Require ip`, `<Files>`/`<FilesMatch>` deny | Translate to `accessControl` |
| `php_value`/`php_flag`/`php_admin_value`/`php_admin_flag` | Translate into `phpIniOverride` using the per-site allow-list; `auto_prepend_file` only inside the account home; `extension`, `zend_extension`, `include_path` outside home, `error_log` outside home rejected |
| `SetEnv` | Translate to context `setenv`-equivalent (env entry) when the name is allow-listed; reject `LD_*`, `PATH`, `PHPRC`, `LSAPI_*` |
| `SetEnvIf`, `SetEnvIfNoCase`, `BrowserMatch`, `UnsetEnv` | Reject (no equivalent condition engine for environment) |
| `Redirect`, `RedirectMatch`, `RedirectPermanent`, `RedirectTemp` | Translate to rewrite rules |
| `AddOutputFilterByType DEFLATE`, `SetOutputFilter DEFLATE` | Ignore with warning (OLS gzip is already enabled per vhost) |
| `FileETag`, `ServerSignature`, `TraceEnable`, `HostnameLookups` | Ignore with warning |
| `mod_security` (`SecRule`, `SecRuleEngine`, …) | Reject with a pointer to the panel WAF |
| Anything unknown | Reject with file/line and a suggested replacement |

## Safety rules

- Only paths inside the account home are accepted for `AuthUserFile`,
  `AuthGroupFile`, `ErrorDocument`, `php_value auto_prepend_file`,
  `php_value error_log`, `session.save_path`, `upload_tmp_dir`.
- No proxy flags, no handler changes, no CGI/SSI, no `Options +ExecCGI`.
- Headers whose name is not a valid RFC 7230 token, or whose value contains CR/LF,
  are rejected (response splitting).
- `Redirect`/`ErrorDocument` targets must be `http`/`https` absolute URLs or
  local paths; `javascript:`/`data:` are rejected.
- Deny rules are evaluated before allow rules; a context that ends up
  unauthenticated/unreachable is a hard error, never a silent "public".
- Compilation is atomic: write temp file, `nginx -t` equivalent for OLS
  (`/usr/local/lsws/bin/openlitespeed -t`), reload, roll back on failure.

## Verified OLS behaviour (probed on OpenLiteSpeed 1.9.5)

These were confirmed against a scratch vhost, not taken from documentation:

| Feature | Result |
| --- | --- |
| `extraHeaders` in a context (`X-Probe: yes`, `unset X-Probe`) | works, adds/removes response headers |
| `unset Content-Type` followed by `Content-Type: …` | replaces the header (a bare set duplicates it) → used for `AddType`/`AddCharset`/`AddEncoding` |
| `errorPage 404 { url /404.html }` | works |
| `realm` + context `required valid-user` + `authName` | works; `authName` must be unquoted or the quotes end up inside the challenge |
| `accessControl { deny * }` / `deny <ip>` + `allow *` | works (403) |
| `expires { enableExpires 1; expiresByType text/plain=A60; expiresDefault A30 }` | works at **vhost level only**; a context-level block is silently ignored |
| `index { autoIndex 0 }` | works |
| `phpIniOverride` at **context** level | works (verified `memory_limit` 256M at `/`, 123M at `/sub/`) |
| `setenv` inside a context | silently ignored — no OLS equivalent, so `SetEnv` is rejected rather than dropped |
| `context exp:^.*\.txt$` (regex context) | works |
| `[T=…]` rewrite flag | ignored by OLS; MIME changes must use header replacement |
| `addDefaultCharset` in a vhost | no effect observed |

Consequences for the compiler: `Expires*`, `ErrorDocument`, `DirectoryIndex`
and `php_value` at the document root are vhost-level; `Header`, `AddType`
(via `unset Content-Type` + set), auth, access control and per-directory
`php_value` are context-level. `SetEnv`/`SetEnvIf` have no equivalent and are
rejected (never silently ignored, because apps rely on them for configuration).

## Operational notes

- `AuthUserFile`/`AuthGroupFile` are copied into
  `/usr/local/lsws/conf/vhosts/<domain>/bpanel-auth-<n>` (0640, `root:www-data`)
  when the plan is applied, because OpenLiteSpeed's workers run as `www-data`.
  The account's own password file can stay private (`0600`/`0640`).
- Files written outside the panel (a plugin, FTP, WP admin) are picked up by a
  60-second scanner that recompiles only when a `.htaccess` mtime/size changed.
- Removing the last `.htaccess` deletes the compiled fragment and the report, so
  no stale rules keep running.
- `PUT /api/v1/domains/:id/htaccess` validates through the same compiler and
  returns `400 invalid_htaccess` with the offending line, instead of writing a
  file that would later be rejected.

## Out of scope (documented, rejected)

`mod_proxy`/`[P]`, CGI/SSI handlers, `mod_security`, `mod_rewrite` maps
(`RewriteMap`), `SetEnvIf` condition engines, `<If>` expressions, per-directory
`Options` semantics that OLS cannot apply (symlinks, MultiViews).