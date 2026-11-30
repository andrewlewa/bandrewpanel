# BPanel documentation

| Document | What it covers |
| --- | --- |
| [INSTALL.md](INSTALL.md) | one-line install, manual install, nodes, TLS, upgrades |
| [OPERATIONS.md](OPERATIONS.md) | services, backups, DNS, mail, PHP-FPM, incidents |
| [API.md](API.md) | auth, tokens, endpoints, examples, webhooks |
| [DESIGN.md](DESIGN.md) | dark-orange design tokens and UI rules |
| [FEATURE-AUDIT.md](FEATURE-AUDIT.md) | requested inventory vs. implemented/tested, open blockers |
| [FEATURES.md](FEATURES.md) | capability matrix and integration boundaries |
| [PRODUCTION-READINESS.md](PRODUCTION-READINESS.md) | go-live and security checklist, residual risk |
| [ARCHITECTURE.md](ARCHITECTURE.md) | control plane, agent, provisioning and threat model |

Start with INSTALL, then read PRODUCTION-READINESS before exposing a panel to the
internet. FEATURE-AUDIT is the source of truth for what is not built yet; do not
claim an item is available based only on this documentation.
