# BPanel redesign status

This is the implementation ledger for the application-wide redesign. It records the six page archetypes, shared primitives, migration coverage and the remaining visual-QA work.

## Architecture

The shell assigns every route a `data-archetype` value so the application has one structural vocabulary:

| Archetype | Routes | Pattern |
| --- | --- | --- |
| Overview | `/dashboard` | Status, exception and next-action summary |
| Index | Accounts, Nodes, Packages, Resellers, Domains, Email, Databases, SSL, Cron, Apps, WordPress, Backups, FTP | Header, toolbar, collection, row actions, pagination |
| Detail | `/accounts/:id` | Back link, object header, tabs, summary rail, actions |
| Workbench | Files, DNS, Webmail, Developer | Persistent context and split working canvas |
| Monitor | Monitoring, Services, Security, Audit | Time range, health, metrics, logs |
| Settings | Settings, Profile | Section navigation, one save action, unsaved state |

Shared primitives are `PageHeader`, `PageTabs`, `Card`, `StatCard`, `DataTable`, `EmptyState`, `ErrorBlock` and `CodeSurface`. `PageTabs` is a segmented control with keyboard navigation; `CodeSurface` consumes the `--code-*` token family. Pages do not define a local tab strip, code palette or empty-state shell.

## Migration and verification

- All admin routes were smoke-tested at desktop and mobile viewports with a legitimate admin session; no route redirected to login and no `Cannot GET` screen appeared.
- Client dashboard was verified with a legitimate admin-created impersonation session.
- Reseller dashboard was verified with a temporary reseller account created through the admin API, then removed after capture; the reseller shell hides global fleet status and renders only scoped metrics.
- Desktop and mobile screenshots are stored under `.impeccable/review/` as working QA evidence, not shipped assets.
- Dark and light token contrast was checked at the semantic-pair level; secondary, tertiary and primary text pass 4.5:1 on the canvas, panels and raised surfaces.
- Remaining explicit visual-QA gap: every authenticated state behind client/reseller permission-denied controls, not the role dashboards themselves.

## Deliberate boundaries

- Routes, API contracts, RBAC and business logic are unchanged.
- The existing product name, logo and graphite/ember identity remain the source of truth.
- Page content that already fits an archetype keeps its data workflow; migration is structural rather than a rewrite of every form.
- Legacy components are retained until their last consumer is migrated.
- A fresh full visual pass against every authenticated role remains required before calling the redesign production-complete.
