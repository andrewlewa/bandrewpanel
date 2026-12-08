# Agent TLS — per-node plan

Decision: agent transport is secured **per node**, not globally. One node's
certificate or tunnel must never affect another node, and a node that is down
must only fail its own calls (each call already has its own timeout).

## Current state

- `install.sh` installs the agent over **plain HTTP**. It binds `127.0.0.1:8443`
  in panel/both modes and `BPANEL_AGENT_BIND` in agent mode (a public or
  WireGuard address when the panel runs elsewhere).
- `install.sh` obtains a Let's Encrypt certificate only for the panel domain
  (nginx), never for an agent listener.
- The panel certificate is never reused for agent transport: each node gets its
  own key/certificate or tunnel.
- The API stores `scheme` per row in `nodes`, so mixed `http`/`https` nodes are
  already supported by the data model.
- A TLS listener inside the Rust agent (`axum-server` 0.7 and 0.8) crashed with
  `SIGSEGV` on this build and was removed. Do not re-add it without proving it
  on a spare port first.

## Per-node design (installer responsibility)

1. Generate a node key and certificate on the node itself:
   - SAN must contain the address the API uses (`10.x.x.x` for WireGuard,
     `127.0.0.1` for a local node).
   - Keep the CA (or self-signed cert) on the panel host and trust it with
     `NODE_EXTRA_CA_CERTS` for `bpanel-api`.
2. Terminate TLS in front of the agent, so the agent binary stays unchanged:
   - `stunnel` (or nginx `stream`) listens on `127.0.0.1:8443` with the node
     certificate and forwards to the agent on `127.0.0.1:8444`.
   - Verify with `ss -lntp` that the agent is actually listening on 8444
     **before** pointing stunnel at it; a service that reports `active` is not
     proof that the port is open.
3. Register the node with `scheme=https`; leave every other node untouched.
4. Add a renewal hook that restarts the TLS terminator only for that node.

## Why not global TLS

- A single misconfigured certificate would break every node at once.
- Nodes reached over WireGuard are already encrypted; adding TLS there is
  optional and can be enabled per node later.
- Per-node rollout allows one pilot node to be validated before the rest.