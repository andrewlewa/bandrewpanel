# OpenLiteSpeed backend

BPanel can serve customer websites with **OpenLiteSpeed (OLS)** instead of nginx. The node agent
owns all generated configuration; the panel never writes web-server files directly.

## How the backend is selected

`/etc/bpanel/agent.toml`:

```toml
web_server = "openlitespeed" # or "nginx"
web_http_port = 80
web_https_port = 443
panel_domain = "panel.example.com"
```

`nginx` remains the default for compatibility. With `openlitespeed`, the agent routes every site
operation (`create`, `delete`, `suspend`, `unsuspend`, `extras_sync`, `php_version`, SSL) through
`crates/agent/src/ops/ols.rs`. The two backends share the same per-domain metadata in
`/var/lib/bpanel/sites/<domain>.json`, so switching a node is a configuration change, not a fork.

## Generated layout

- `/usr/local/lsws/conf/bpanel/generated.conf` — one HTTP and one HTTPS listener plus the vhost map.
- `/usr/local/lsws/conf/vhosts/<domain>/vhconf.conf` — one native OLS vhost per customer site.
- `/usr/local/lsws/conf/vhosts/panel/vhconf.conf` — reverse proxy to `127.0.0.1:7000` for BPanel.
- `/var/lib/bpanel/ols-extras/<domain>.json` — the safe per-site rules copied from the panel.
- `/etc/bpanel/ssl/` — site certificates installed by the agent; the listener uses a default
  self-signed certificate for hosts without their own TLS certificate.

Only `/usr/local/lsws/conf/bpanel/*.conf` is generated. The stock OLS files are not rewritten,
apart from adding one `include /usr/local/lsws/conf/bpanel/*.conf` line and setting the server
user/group to `www-data`.

## PHP isolation

Each PHP site gets an LSAPI external process and `setUIDMode 2`, so PHP runs as the hosting
account (for example `demo`), never as `www-data` or root. `phpIniOverride` contains:

- `open_basedir` limited to the account home, `/tmp` and `/usr/share/php`;
- private upload/session/temp directories under the account home;
- only allow-listed PHP values from the panel's PHP tab.

Allowing arbitrary `php.ini` files or arbitrary `.so` uploads would let one customer execute
code in another customer's process or destabilise the web server. BPanel therefore exposes a
safe allow-list of PHP directives (memory, uploads, execution time, input limits, session,
opcache and realpath settings) and keeps native extension installation under administrator
control. An administrator can install a vetted `lsphp<version>-<extension>` package on the node
from the website's PHP tab; the extension is then available to websites using that PHP version.

OpenLiteSpeed's per-vhost `autoLoadHtaccess` support is enabled, so a website's own
`.htaccess` mod_rewrite rules are read for that vhost only. OLS caches these rules; after editing
an existing `.htaccess` file the node must be restarted (the agent startup does this) before the
new rules take effect. Non-rewrite Apache directives are ignored.

## Certificates

Site certificates are obtained by `certbot` using the site's document root as a webroot. The
agent installs the certificate into `/etc/bpanel/ssl/<domain>.{crt,key}` and regenerates the
vhost only after the certificate is present. The panel domain uses
`/var/www/html` for ACME HTTP-01 renewals; its OLS vhost has a small
`/.well-known/` static context before the API proxy.

## Cutover from nginx

1. Build and install the agent from this repository.
2. Stop and disable nginx: `systemctl disable --now nginx`.
3. Set `web_server = "openlitespeed"`, the ports and `panel_domain` in `/etc/bpanel/agent.toml`.
4. `systemctl restart bpanel-agent` — it generates the listeners and vhosts and restarts OLS.
5. Verify the panel, each customer domain and a PHP file over HTTPS.
6. Keep a copy of `/etc/nginx` until the migration is accepted.

On this deployment the panel, demo site and test site were verified on OLS, including PHP
execution as the account user, per-site headers/IP rules, certificate SNI and certbot dry-run
renewals for the panel, demo and test domains.
