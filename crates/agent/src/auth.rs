use std::sync::Arc;

use axum::http::HeaderMap;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::{error::AgentError, AppState};

type HmacSha256 = Hmac<Sha256>;

const MAX_SKEW_SECONDS: i64 = 300;
const MAX_NONCES: usize = 50_000;

pub fn header(headers: &HeaderMap, name: &str) -> Result<String, AgentError> {
    let value = headers
        .get(name)
        .ok_or_else(|| AgentError::new(401, "unauthenticated", format!("Missing {name} header")))?;
    let text = value
        .to_str()
        .map_err(|_| AgentError::new(401, "unauthenticated", "Header is not valid ASCII"))?;
    if text.is_empty() || text.len() > 512 {
        return Err(AgentError::new(
            401,
            "unauthenticated",
            "Header value is invalid",
        ));
    }
    Ok(text.to_string())
}

pub fn verify(state: &Arc<AppState>, headers: &HeaderMap, body: &[u8]) -> Result<(), AgentError> {
    verify_with_extra(state, headers, body, None)
}

/// Verify an upload request, binding the destination headers to the signature so
/// a captured signed body cannot be retargeted to another account or path.
pub fn verify_upload(
    state: &Arc<AppState>,
    headers: &HeaderMap,
    body: &[u8],
    username: &str,
    path: &str,
    overwrite: &str,
) -> Result<(), AgentError> {
    verify_with_extra(
        state,
        headers,
        body,
        Some(&format!("{username}\n{path}\n{overwrite}")),
    )
}

fn verify_with_extra(
    state: &Arc<AppState>,
    headers: &HeaderMap,
    body: &[u8],
    extra: Option<&str>,
) -> Result<(), AgentError> {
    let node = header(headers, "x-bpanel-node")?;
    let timestamp = header(headers, "x-bpanel-timestamp")?;
    let nonce = header(headers, "x-bpanel-nonce")?;
    let signature = header(headers, "x-bpanel-signature")?;

    if node != state.config.node_id {
        return Err(AgentError::new(
            401,
            "unauthenticated",
            "Unknown node identifier",
        ));
    }
    let ts: i64 = timestamp
        .parse()
        .map_err(|_| AgentError::new(401, "unauthenticated", "Invalid timestamp"))?;
    let now = chrono::Utc::now().timestamp();
    if (now - ts).abs() > MAX_SKEW_SECONDS {
        return Err(AgentError::new(
            401,
            "stale_request",
            "Request timestamp is outside the allowed window",
        ));
    }
    if nonce.len() < 8 || nonce.len() > 128 || !nonce.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(AgentError::new(401, "unauthenticated", "Invalid nonce"));
    }
    if signature.len() != 64 || !signature.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AgentError::new(
            401,
            "unauthenticated",
            "Invalid signature format",
        ));
    }

    let body_hash = hex::encode(Sha256::digest(body));
    let mut message = format!("{node}\n{timestamp}\n{nonce}\n{body_hash}");
    if let Some(extra) = extra {
        message.push('\n');
        message.push_str(extra);
    }
    let mut mac = HmacSha256::new_from_slice(state.config.secret.as_bytes())
        .map_err(|_| AgentError::internal("invalid signing key"))?;
    mac.update(message.as_bytes());
    let expected = hex::encode(mac.finalize().into_bytes());

    if expected.as_bytes().ct_eq(signature.as_bytes()).unwrap_u8() != 1 {
        return Err(AgentError::new(
            401,
            "unauthenticated",
            "Signature verification failed",
        ));
    }

    // Only authenticated requests may consume nonce cache entries. Otherwise
    // an unauthenticated client can fill the cache and cause churn.
    {
        let mut seen = state
            .nonces
            .lock()
            .map_err(|_| AgentError::internal("nonce cache poisoned"))?;
        if seen.contains_key(&nonce) {
            return Err(AgentError::new(
                401,
                "replayed_request",
                "This request has already been used",
            ));
        }
        if seen.len() > MAX_NONCES {
            seen.retain(|_, ts| now - *ts < MAX_SKEW_SECONDS);
        }
        seen.insert(nonce.clone(), now);
    }

    Ok(())
}
