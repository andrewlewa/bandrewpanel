# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The first primary user is **Bandrew Cloud**, acting as the hosting operator that runs BPanel as a managed service. The operational team uses the panel to provision and support customer hosting without orchestrating each node by hand.

The product model also exposes three roles that future work must preserve: **administrator** for the fleet and platform, **reseller** for delegated account ownership, and **client** for the hosting customer managing their own sites, mail, files, DNS, databases, SSL, and backups.

## Product Purpose

BPanel is a multi-node hosting control panel for Debian and Ubuntu fleets. It gives an operator one auditable surface for hosting accounts, websites, DNS, mail, databases, SSL, backups, files, and resource usage.

The operating goal is for Bandrew Cloud to run the hosting lifecycle end to end from the panel, with privileged node changes going through the signed node agent rather than through the web control plane.

## Positioning

BPanel separates the internet-facing control plane from privileged node execution. The Node.js/Fastify control plane owns state and authorization; every node mutation is sent to the Rust agent running on that node over signed HTTP.

That boundary is the durable product claim: a multi-node, self-auditing operating surface for a Debian/Ubuntu hosting fleet, not a single-server admin page.

## Operating Context

BPanel is operated as a **managed SaaS by Bandrew Cloud**. Customers use the client panel; Bandrew Cloud staff use the administrator and reseller surfaces.

The deployed environment is Debian/Ubuntu with PostgreSQL, Redis, OpenLiteSpeed (or nginx for a node that has not been migrated), BIND, Postfix, Dovecot, MariaDB, PHP/LSAPI, and the Rust node agent. A self-hosted installer exists so the managed service can be deployed on controlled infrastructure; it does not change the primary managed-service model.

The repository is the implementation source of truth, with deployment and operating guidance in `docs/INSTALL.md` and `docs/OPERATIONS.md`.

## Capabilities and Constraints

Confirmed capabilities:

- multi-node fleet with `web`, `mail`, `dns`, `db`, and `backup` roles;
- account, package, reseller, and client lifecycle management;
- websites, isolated PHP processes (OpenLiteSpeed LSAPI or PHP-FPM), redirects, error pages, MIME types, and hotlink controls;
- DNS zones and records with validation and DNSSEC controls;
- virtual mail domains, mailboxes, aliases, DKIM, Sieve, autoresponders, and queue controls;
- PostgreSQL/MariaDB databases, users, grants, and dumps;
- SSL issuance, installation, renewal, and force-HTTPS controls;
- file manager, FTP, cron, backups, monitoring, security controls, Git, WordPress, and a command runner scoped to a hosting user;
- a built-in webmail client and an API with scoped tokens.

Technical constraints:

- The control plane never runs privileged node commands itself; node work belongs to the agent.
- The agent is a root service on the node. Its secret is the highest-value node credential.
- The command runner executes arbitrary commands as the hosting user by design; it is not a root shell and must not be presented as a sandbox.
- Optional services such as a WAF, SpamAssassin/Rspamd, and ImageMagick are integrations with their own operating requirements.
- Filesystem quota depends on the node filesystem being mounted with project quota.

Open decisions to confirm before launch:

- pricing, packaging, and the commercial launch date;
- public signup and self-service onboarding;
- SLA, support tiers, and customer-facing guarantees;
- the migration and import story for customers coming from another panel.

## Brand Commitments

The product name is **BPanel**. It is an independent product and must not use third-party hosting-panel brand names in code, documentation, UI, commits, or customer-facing copy.

The default logo is the orange rounded-square “B” mark in `apps/web/public/favicon.svg`, with the in-app mark implemented in `apps/web/src/components/brand.tsx`. Administrators can replace the in-app mark with an uploaded PNG, JPEG, WebP or GIF (up to 2 MB) under **Settings → Branding**; the mark falls back to the built-in BPanel mark when no custom logo is configured. The panel-name wordmark can stay visible beside a custom logo (default on), and the browser favicon follows the uploaded logo automatically. The current visual system is documented separately in `docs/DESIGN.md`; this product record does not redefine it.

## Evidence on Hand

- Logo asset: `apps/web/public/favicon.svg`.
- In-app brand mark: `apps/web/src/components/brand.tsx`.
- Product and architecture documentation under `docs/`.

Not yet available and not to be fabricated:

- customer testimonials or named customers;
- case studies, benchmarks, or independently verified performance claims;
- public pricing or commercial terms;
- production customer logos beyond the BPanel mark;
- an external security certification or penetration-test report.

## Product Principles

1. **Keep the control plane and node root separate.** Authorization and state live in the control plane; privileged execution belongs to the signed agent on the node.
2. **Operate the whole fleet, not one server.** Every important workflow should make sense when accounts span multiple nodes and roles.
3. **Make the lifecycle auditable.** Account changes, privileged actions, and security events should leave a trace the operator can verify.
4. **Report real capability, not aspiration.** Label integrations and unfinished flows honestly instead of pretending an external service is bundled.
5. **Protect the brand boundary.** Use neutral, independent product language; never borrow a commercial panel’s name or identity.

## Accessibility & Inclusion

The documented product target is WCAG AA for the web panel: visible keyboard focus, text labels for status, adequate contrast, touch targets of at least 40px, and reduced-motion support. These are product commitments recorded in `docs/DESIGN.md`, not a claim of completed third-party certification.
