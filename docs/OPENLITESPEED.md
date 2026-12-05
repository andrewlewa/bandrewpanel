# nginx edge + OpenLiteSpeed backend

BPanel runs customer websites behind **OpenLiteSpeed (OLS)** while **nginx remains the public
edge and panel management front**. nginx terminates TLS, serves the panel/API and proxies each
customer hostname to an isolated OLS vhost on loopback. This keeps management on nginx while
giving customer sites OLS/LSAPI and per-site `.htaccess` support.

```
client :443 -> nginx edge (TLS, ACLs, panel, ACME)
                    |
                    +-- panel/API -> 127.0.0.1:7000
                    +-- site host -> 127.0.0.1:8448 (OLS HTTPS, SNI per vhost)
                                     or 127.0.0.1:8080 (OLS HTTP)
```

OLS only listens on loopback and is never a public origin.

## Backend modes

`/etc/bpanel/agent.toml`:

```toml
web_server = "nginx-ols" # nginx public edge + OpenLiteSpeed website backend
web_http_port = 80
web_https_port = 443
backend_http_port = 8080   # loopback OLS HTTP
backend_https_port = 8448  # loopback OLS HTTPS/SNI
panel_domain = "panel.example.com"
```

| `web_server` | Behaviour |
| --- | --- |
| `nginx` | nginx serves websites directly with PHP-FPM (legacy mode) |
| `nginx-ols` / `hybrid` / `ols-proxy` | nginx edge proxies websites to loopback OLS (recommended) |
| `openlitespeed` / `ols` | direct OLS public listener (fallback, no nginx edge) |

The node agent owns all generated configuration; the panel never writes web-server files
directly. The same per-domain metadata in `/var/lib/bpanel/sites/<domain>.json` drives both
backends.

## Generated layout

- nginx:
  - `/etc/nginx/sites-available/<domain>.conf` — public HTTP/HTTPS edge for the website;
  - `/etc/nginx/conf.d/00-bpanel-proxy-map.conf` — WebSocket/`Connection` map;
  - `/etc/nginx/conf.d/bpanel-suspended-<domain>.conf` — 403 block while suspended;
  - the panel vhost is managed separately and still proxies `/` to the API on `127.0.0.1:7000`.
- OpenLiteSpeed:
  - `/usr/local/lsws/conf/bpanel/generated.conf` — loopback HTTP/HTTPS listeners and vhost map;
  - `/usr/local/lsws/conf/vhosts/<domain>/vhconf.conf` — one OLS vhost per site;
  - `/var/lib/bpanel/ols-extras/<domain>.json` — per-site rules from the panel;
  - `/etc/bpanel/ssl/` — site certificates and the default listener certificate.

Only `/usr/local/lsws/conf/bpanel/*.conf` is generated. The stock OLS files are not rewritten
apart from one include line and the server user/group (`www-data`).

## nginx edge security

The generated site vhost:

- terminates TLS with the site's `/etc/bpanel/ssl/<domain>.crt` certificate;
- proxies with `Host`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`, WebSocket upgrade
  and SNI (`proxy_ssl_name $host`);
- serves `/.well-known/acme-challenge/` from the site document root for certbot;
- denies direct access to dotfiles including `.htaccess`;
- denies backup/database/archive-looking paths at the edge;
- adds `nosniff`, `SAMEORIGIN` and a strict referrer policy;
- exposes only nginx on 80/443. OLS listeners bind `127.0.0.1`.

The panel vhost serves ACME from `/var/www/html/.well-known/acme-challenge/` before proxying
everything else to the API. Keep that location when editing the panel vhost or panel
certificate renewal will fail.

## PHP isolation

Each PHP site gets an LSAPI external process and `setUIDMode 2`, so PHP runs as the hosting
account (for example `demo`), never as `www-data` or root. `phpIniOverride` contains:

- `open_basedir` limited to the account home, `/tmp` and `/usr/share/php`;
- private upload/session/temp directories under the account home;
- only allow-listed PHP values from the panel's PHP tab.

Native extension installation stays administrator-controlled: the PHP tab can install a vetted
`lsphp<version>-<extension>` package on the website's node. Arbitrary `.so` uploads are
intentionally disabled. The panel API also rejects unsupported `php_ini` keys and unsafe values.

## .htaccess

OLS per-vhost `autoLoadHtaccess` is enabled. A website's `.htaccess` is read only by that site's
OLS process and cannot change nginx, the panel or another vhost.

BPanel adds a validation layer before a `.htaccess` file reaches disk (file manager, editor,
upload, rename and copy paths):

- allows `RewriteEngine`, `RewriteBase`, `RewriteCond`, `RewriteRule`, safe `Options` flags,
  `DirectoryIndex`, `ErrorDocument`, `AddType` (without PHP/CGI mappings), `AddEncoding`,
  `AddDefaultCharset`, `DefaultLanguage`, `LanguagePriority` and `Header`;
- allows only `<IfModule mod_rewrite.c>` / `<IfModule mod_rewrite>` blocks;
- rejects PHP handlers/flags, `SetHandler`, `AddHandler`, auth directives, module loading,
  proxy/environment rewrite flags (`P`, `PROXY`, `E`, `ENV`) and Apache sections;
- limits the file to 128 KB and rejects NUL bytes.

When a site has a non-empty `.htaccess`, BPanel removes the automatic front-controller rewrite
from the OLS vhost so customer rules run first. Saving, uploading, renaming, copying or deleting
`.htaccess` regenerates the vhost and reloads OLS automatically. A write through SFTP or FTP
bypasses the panel validator; OLS still limits the file to its per-vhost rewrite engine.
Non-rewrite Apache directives are not supported.

## Certificates

Site certificates are obtained by `certbot` using the document root as a webroot. nginx serves the
HTTP-01 challenge at the edge, and OLS receives normal traffic only after nginx succeeds.
`certbot renew --dry-run` succeeds for the panel, demo and dev3 certificates in this
configuration.

## Migration from direct OLS (completed on the dev node)

1. Deploy the agent with this mode.
2. Back up `/etc/bpanel/agent.toml`, `/etc/nginx` and `/usr/local/lsws/conf/bpanel`.
3. Set `web_server = "nginx-ols"`, `backend_http_port = 8080`,
   `backend_https_port = 8448` and `panel_domain`.
4. `systemctl restart bpanel-agent`.
5. The agent writes the loopback OLS listener, migrates each site vhost to an nginx proxy vhost,
   tests nginx and starts/enables nginx. Verify panel, each site and a PHP file.
6. Keep the backups until the edge has been accepted.
