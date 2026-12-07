# AGENTS.md — BPanel

Guidance for coding agents (OpenCode and others) working in this repository.

## What this project is

BPanel is a multi-node hosting control panel for Debian/Ubuntu fleets:

| Layer | Stack | Location |
| --- | --- | --- |
| Control plane API | Node.js + TypeScript (Fastify), PostgreSQL, Redis | `apps/api` |
| Web UI | React + Vite + TypeScript | `apps/web` |
| Shared types/schemas | TypeScript (zod) | `packages/shared` |
| Node agent | Rust (axum), runs as root, HMAC-signed RPC | `crates/agent` |
| Schema/migrations | PostgreSQL SQL | `db` |
| Deployment | `install.sh`, `deploy/`, `infra/` | repo root |

The control plane never runs privileged commands itself. Every node operation is validated in the API, then sent to the Rust agent on the node (`domain.action` RPC, HMAC + nonce). Keep that boundary intact: new privileged work belongs in `crates/agent`, not in Node.

## Non-negotiable rules

1. **Branding/trademark.** Never use any commercial hosting-panel vendor name (product or company) in code, docs, UI strings, commits, comments, migrations, or chat. Use neutral names: "BPanel Admin", "BPanel Client", "BPanel Node Agent". The product is an independent panel.
2. **Language.** Code, comments, docs and UI copy are English. The user writes in informal Indonesian.
3. **No hardcoded PHP versions.** Always probe the node agent (`phpVersionsForNode`) and offer only installed versions. Never write `8.3`-style constants into UI or API logic.
4. **Secrets never enter the repo.** No keys, passwords, tokens, or `VPS` credentials in tracked files, logs, or commits. Use env vars and `*.env` files that are gitignored.
5. **Repo stays private.** Never make the GitHub repo public; never push to a public mirror.
6. **Destructive commands.** Do not run `rm -rf`, `DROP DATABASE`, `userdel`, firewall flushes, or service reconfigurations against a live host unless the change is part of the task and reversible; prefer a backup first.

## Security invariants

- Validate all input at the API boundary with zod schemas in `packages/shared`, and re-validate in the agent. The agent is the last line of defence.
- File manager: reject path traversal, symlink escapes, NUL bytes, and deletion of reserved directories (`etc`, `logs`, `public_html`, `tmp` at account root are protected per product rules); resolve real paths before acting.
- Per-account PHP settings (`php.ini` overrides, extensions) must be sandboxed per site/account — never edit the global `php.ini`, never allow cross-account influence, and only allow-list directives.
- `.htaccess` support is allow-listed: rewrite directives, safe `Options`/`DirectoryIndex`/`ErrorDocument`/`AddType`/`Header`; reject `php_value`, handlers, auth directives, proxy/environment flags, sections, NUL bytes, and oversize files.
- Web server layout: nginx is the public edge (TLS, panel/API, reverse proxy); OpenLiteSpeed runs behind nginx on loopback (`127.0.0.1:8080`, `127.0.0.1:8448`) and serves customer sites per account. Never expose OLS ports publicly. nginx `-t` (or OLS equivalent) must pass before reload, with rollback of the previous config on failure.
- Suspend must cut HTTP and HTTPS together; force-HTTPS must 301 before content; direct `/.htaccess` access must be blocked at the edge.
- Validate uploaded images by magic bytes, not by client content type.

## UI rules

- Palette: orange `#F97316` accent + neutral dark tokens (`#111111`, `#1A1A1A`, `#303030`, `#F5F5F5`, `#A1A1AA`). Never use blue, cyan, or purple as an accent. No gradients, no decorative shadows, tokens only — no raw hex in components.
- Six page archetypes are mandatory (`data-archetype`); reuse shared primitives instead of inventing page-specific layouts, and avoid unnecessary Card wrappers.
- Apple-clean: generous whitespace, one primary action per view, tables over card grids for dense data.

## Build and verify (definition of done)

```bash
pnpm install
pnpm typecheck                     # shared + all packages, must be clean
pnpm build                         # shared, web, api
cargo fmt --check --all
cargo test -p bpanel-agent         # unit tests
cargo build --release -p bpanel-agent
pnpm e2e                           # against a running stack, when server-side changes are involved
```

For anything touching the agent or nginx/OLS, verify live on the dev host after deploy: panel `/healthz`, a customer site 200 over HTTP and HTTPS, suspend/unsuspend, and `nginx -t`. Report actual command output, not assumptions.

## Deployment (dev VPS)

- Host: `root@95.135.92.247` (Ubuntu 24.04), panel at `https://bandrewdb.eu.org`.
- API dist: `/opt/bpanel/apps/api/dist`; web dist: `/opt/bpanel/apps/web/dist`; agent binary: `/usr/local/bin/bpanel-agent`.
- Services: `bpanel-api`, `bpanel-agent`, `nginx`, `lshttpd`. Restart only what changed.
- Dev phase: data loss is acceptable, errors are not. Fix breakage immediately rather than leaving the stack red.

## Git

- Conventional commits (`feat:`, `fix:`, `docs:`, `chore:`), scoped when useful (`fix(php): …`).
- No force-push to `main`. CI must be green before reporting a task complete.
- Keep diffs focused; do not reformat unrelated files.