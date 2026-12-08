Refactor `/home/bandrew/Documents/GitHub/bandrewpanel/install.sh` into a mode-aware installer. Keep the existing `both` behaviour byte-for-byte equivalent where possible; do not rewrite unrelated logic.

## Required modes

Support both flags and env:

- `--panel` or `BPANEL_MODE=panel` — control plane only.
- `--agent` or `BPANEL_MODE=agent` — node agent only.
- `--both`  or `BPANEL_MODE=both` — panel + agent on one host (current default).
- `--help` prints usage.
- If no mode is given and stdin is a TTY, show a numbered menu (1 panel, 2 agent, 3 both, default 3). Non-interactive default stays `both` so existing one-liners keep working.

## panel mode

Install only what the control plane needs: Node.js/pnpm, PostgreSQL, Redis, nginx, certbot, build `apps/api` and `apps/web`, run DB migrations, bootstrap the admin user, install `bpanel-api.service`, configure the panel nginx vhost and certificate. Do **not** install OpenLiteSpeed, PHP, mail (Postfix/Dovecot), BIND, vsftpd, quota, WP-CLI, or build the Rust agent. Do not create `/etc/bpanel/agent.toml` and do not register a local node.

## agent mode

Install only node services: nginx edge + OpenLiteSpeed, PHP versions, mail, DNS, FTP, quota, Rust toolchain and the agent binary. Do **not** install PostgreSQL/Redis for the panel, do not build the API/web, do not run migrations and do not bootstrap an admin.

The agent must not need the panel reachable at install time. Read its identity from:

- `BPANEL_PANEL_URL` (optional, stored as `panel_url`)
- `BPANEL_NODE_ID` (required; written into agent.toml and printed at the end)
- `BPANEL_NODE_SECRET` (required; written into agent.toml, mode 0600)
- `BPANEL_AGENT_BIND` (default `127.0.0.1:8443`)

Generate a random secret if `BPANEL_NODE_SECRET` is empty and print it once, clearly marked, so the operator can paste it into the panel when adding the node. Never print an existing secret.

At the end print exactly what to do next in the panel: Nodes → Add node, address (public or WireGuard IP), port 8443, node id, secret, then test connectivity.

## both mode

Current behaviour: panel plus agent on the same host, local node registered with address `127.0.0.1`.

## Docs

Update `docs/INSTALL.md` with the three modes, the env vars for agent mode, and the "add node in panel" flow. Add a short note that agent TLS is per node (`docs/AGENT-TLS.md`).

## Constraints

- `bash -n install.sh` must pass.
- Do not remove existing flags, `set -euo pipefail`, or the private-source `BPANEL_SOURCE_DIR` path.
- Keep the script idempotent: re-running a mode must not duplicate units, vhosts, or users.
- Follow the existing style (functions, logging helpers).
- Do not commit or push; leave changes in the working tree.