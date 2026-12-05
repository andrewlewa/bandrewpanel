# BPanel API

Base URL: `https://panel.example.com/api/v1`

All responses use a consistent envelope:

```json
{ "ok": true, "data": {} }
{ "ok": false, "error": { "code": "validation_failed", "message": "…", "details": [] } }
```

## Authentication

### Browser session

```http
POST /api/v1/auth/login
Content-Type: application/json

{ "email": "admin@example.com", "password": "…", "remember": true }
```

The response sets an HttpOnly session cookie and a readable CSRF cookie. Every
mutating session request must also send the CSRF value:

```http
X-CSRF-Token: <csrf_token from the login response>
```

Sessions are server-side, idle-limited and revocable. A successful login can
require a second step when TOTP is enabled (`TwoFactorRequired`).

### API token

Create a token in **Profile & Security → API tokens**, then send:

```http
Authorization: Bearer bpa_xxxxx_yyyyy
```

Tokens are hashed at rest, scoped and may have an expiry. They do not use CSRF.
`GET /me` returns the effective role, account and scopes.

## Common endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/healthz` | liveness + PostgreSQL/Redis state (public) |
| GET | `/public/branding` | panel name/accent/logo for the login screen |
| GET | `/public/branding/logo` | uploaded public logo bytes (404 when unset) |
| POST/DELETE | `/settings/branding/logo` | upload or remove the admin-configured logo |
| POST | `/auth/login` | password login, optional TOTP challenge |
| POST | `/auth/2fa/verify` | finish a TOTP/recovery-code challenge |
| GET | `/me` | current user, permissions, branding |
| GET | `/dashboard` | role-scoped dashboard payload |
| GET/DELETE | `/me/sessions/:id` | list/revoke sessions |
| GET/POST/DELETE | `/me/tokens` | API tokens |
| GET | `/nodes` | node inventory (clients see a reduced view) |
| POST | `/accounts` | create and provision an account |
| POST | `/accounts/:id/terminate` | terminate account and clean node state |
| POST | `/accounts/:id/reprovision` | retry provisioning safely |
| GET/POST | `/domains` | domains, subdomains and aliases |
| GET/POST/PATCH/DELETE | `/dns/zones`, `/dns/zones/:id/records` | DNS editor |
| GET/POST/PATCH/DELETE | `/mail` | mail domains, boxes, aliases, filters, lists |
| GET/POST | `/databases` | databases, users, grants, dumps |
| GET/POST | `/ssl` | certificates, issuance, renewal, install |
| GET/POST | `/files` | file manager operations (multipart upload supported) |
| GET/POST | `/backups` | snapshots, schedules, restore, destinations |
| GET/POST | `/webmail/messages` | built-in webmail (IMAPS + submission) |
| GET/POST | `/hooks` | admin HMAC webhooks |

## Examples

### Login and create an account

```bash
curl -c cookies.txt -s https://panel.example.com/api/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@example.com","password":"…"}' | jq

CSRF=$(curl -s -b cookies.txt https://panel.example.com/api/v1/me | jq -r '.data.csrf_token')

curl -b cookies.txt -X POST https://panel.example.com/api/v1/accounts \
  -H "x-csrf-token: $CSRF" -H 'content-type: application/json' \
  -d '{
    "username":"acme",
    "domain":"acme.example",
    "email":"owner@example.com",
    "package_id":"…",
    "node_id":"…",
    "password":"a-long-initial-password"
  }'
```

Successful provisioning returns `steps` with `node`, `system_user`, `web_vhost`,
`dns:*` and `mail:*` entries. A failed step includes the agent error and the
account is left `pending`; fix the node and call `/reprovision`.

### API token request

```bash
curl -H "Authorization: Bearer $BPANEL_TOKEN" \
  https://panel.example.com/api/v1/nodes
```

## Webhooks

Admins can register `POST /api/v1/hooks` with an audit event name such as
`account.create`, `account.terminate`, `backup.create` or `ssl.issue`.

Delivery is a JSON `POST`; when a secret is configured the request carries:

```http
X-BPanel-Signature: sha256=<HMAC-SHA256(secret, raw body)>
```

Delivery failures and HTTP status are stored on the hook row. Webhooks are
fire-and-forget and never fail the audited operation. Avoid sending
authentication events and never expose a webhook URL to an untrusted user.

## Error handling

| Status | Meaning |
| --- | --- |
| 400 | malformed operation |
| 401 | no/expired session or token |
| 403 | role, account or scope denied |
| 404 | resource not found |
| 409 | uniqueness/ownership conflict |
| 422 | Zod validation failure (`details` has field paths) |
| 429 | rate limited |
| 502 | node agent operation failed (message is the agent error) |
