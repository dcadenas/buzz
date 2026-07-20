use buzz_core::kind::KIND_IA_ARCHIVED_LIST;
use buzz_sdk::builders::{build_archive_identity_request, build_unarchive_identity_request};
use nostr::PublicKey;
use serde_json::json;

use crate::agent_management::{build_create, build_update, CreateAgentDraft, UpdateAgentDraft};
use crate::client::BuzzClient;
use crate::error::CliError;
use crate::validate::{read_or_stdin, validate_hex64};
use crate::{AgentsCmd, RespondToArg};

pub async fn dispatch(command: AgentsCmd, client: &BuzzClient) -> Result<(), CliError> {
    match command {
        AgentsCmd::DraftCreate {
            channel,
            display_name,
            system_prompt,
        } => {
            let owner = require_owner(client)?;
            let built = build_create(
                client.keys(),
                &owner,
                CreateAgentDraft {
                    channel_id: channel,
                    display_name,
                    system_prompt: read_or_stdin(&system_prompt)?,
                },
            )?;
            let response = client.publish_ephemeral_event(built.event).await?;
            let mut output: serde_json::Value = serde_json::from_str(&response)
                .map_err(|e| CliError::Other(format!("invalid relay response: {e}")))?;
            if let Some(obj) = output.as_object_mut() {
                obj.insert("request_id".into(), built.request_id.into());
                obj.insert("action".into(), built.action.into());
                obj.insert("saved".into(), false.into());
                obj.insert(
                    "message".into(),
                    "Draft sent to Buzz Desktop for owner review. Nothing changes until the owner saves it."
                        .into(),
                );
            }
            println!("{output}");
            Ok(())
        }

        AgentsCmd::DraftUpdate {
            channel,
            agent_name,
            display_name,
            system_prompt,
            runtime,
            provider,
            model,
            respond_to,
        } => {
            let owner = require_owner(client)?;
            let built = build_update(
                client.keys(),
                &owner,
                UpdateAgentDraft {
                    channel_id: channel,
                    agent_name,
                    display_name,
                    system_prompt: system_prompt.map(|v| read_or_stdin(&v)).transpose()?,
                    runtime,
                    provider,
                    model,
                    respond_to: respond_to.map(RespondToArg::to_wire),
                },
            )?;
            let response = client.publish_ephemeral_event(built.event).await?;
            let mut output: serde_json::Value = serde_json::from_str(&response)
                .map_err(|e| CliError::Other(format!("invalid relay response: {e}")))?;
            if let Some(obj) = output.as_object_mut() {
                obj.insert("request_id".into(), built.request_id.into());
                obj.insert("action".into(), built.action.into());
                obj.insert("saved".into(), false.into());
                obj.insert(
                    "message".into(),
                    "Draft sent to Buzz Desktop for owner review. Nothing changes until the owner saves it."
                        .into(),
                );
            }
            println!("{output}");
            Ok(())
        }

        AgentsCmd::Archive {
            target_pubkey,
            reason,
            replaced_by,
            content,
        } => {
            validate_hex64(&target_pubkey)?;
            let signer_hex = client.keys().public_key().to_hex();
            let auth = resolve_auth(client, &target_pubkey, &signer_hex).await;
            let builder = build_archive_identity_request(
                &target_pubkey,
                &content,
                reason.as_deref(),
                replaced_by.as_deref(),
                auth.as_ref(),
            )
            .map_err(|e| CliError::Usage(format!("invalid archive request: {e}")))?;
            let event = client.sign_event_unchecked(builder)?;
            let event_id = event.id.to_hex();
            client.submit_event(event).await?;
            println!(
                "{}",
                json!({
                    "ok": true,
                    "event_id": event_id,
                    "action": "archive",
                    "target": target_pubkey,
                })
            );
            Ok(())
        }

        AgentsCmd::Unarchive {
            target_pubkey,
            reason,
            content,
        } => {
            validate_hex64(&target_pubkey)?;
            let signer_hex = client.keys().public_key().to_hex();
            let auth = resolve_auth(client, &target_pubkey, &signer_hex).await;
            let builder = build_unarchive_identity_request(
                &target_pubkey,
                &content,
                reason.as_deref(),
                auth.as_ref(),
            )
            .map_err(|e| CliError::Usage(format!("invalid unarchive request: {e}")))?;
            let event = client.sign_event_unchecked(builder)?;
            let event_id = event.id.to_hex();
            client.submit_event(event).await?;
            println!(
                "{}",
                json!({
                    "ok": true,
                    "event_id": event_id,
                    "action": "unarchive",
                    "target": target_pubkey,
                })
            );
            Ok(())
        }

        AgentsCmd::Archived => cmd_archived(client).await,
    }
}

/// Require `BUZZ_AUTH_TAG` and parse the owner pubkey from it. Used only by
/// the `draft-create` and `draft-update` paths.
fn require_owner(client: &BuzzClient) -> Result<PublicKey, CliError> {
    let hex = client
        .auth_tag_owner_hex()
        .ok_or_else(|| CliError::Auth("agent draft requests require BUZZ_AUTH_TAG".into()))?;
    PublicKey::parse(&hex).map_err(|e| CliError::Auth(format!("invalid owner attestation: {e}")))
}

/// Resolve the optional NIP-OA `auth` tag for archive/unarchive requests.
///
/// Mirrors the desktop's `maybe_owner_auth_tag`:
/// - `target == signer`: self path — no auth needed.
/// - Otherwise: fetch target's kind:0, look for an `auth` tag whose owner
///   (index 1) matches the signer. Return it when present; bare (None) when
///   absent or malformed.
async fn resolve_auth(
    client: &BuzzClient,
    target_hex: &str,
    signer_hex: &str,
) -> Option<[String; 4]> {
    if target_hex == signer_hex {
        return None;
    }
    let filter = json!({"kinds": [0], "authors": [target_hex], "limit": 1});
    let raw = client.query(&filter).await.ok()?;
    let events: Vec<serde_json::Value> = serde_json::from_str(&raw).ok()?;
    let event = events.into_iter().next()?;
    let tags = event.get("tags")?.as_array()?;
    for tag in tags {
        let matched = (|| {
            let elems = tag.as_array()?;
            if elems.len() >= 4 && elems[0].as_str()? == "auth" && elems[1].as_str()? == signer_hex
            {
                Some([
                    elems[0].as_str()?.to_owned(),
                    elems[1].as_str()?.to_owned(),
                    elems[2].as_str()?.to_owned(),
                    elems[3].as_str()?.to_owned(),
                ])
            } else {
                None
            }
        })();
        if matched.is_some() {
            return matched;
        }
    }
    None
}

/// Read and verify the relay's NIP-IA archived-identities snapshot (kind 13535).
///
/// Three trust states:
/// - State 1: no events — `{"archived": []}`, exit 0
/// - State 2: event passes all checks — `{"archived": [...]}`, exit 0
/// - State 3: trust failure — error, exit nonzero
async fn cmd_archived(client: &BuzzClient) -> Result<(), CliError> {
    // Fetch NIP-11 info to get the relay's self pubkey.
    let nip11_raw = client
        .get_public("/")
        .await
        .map_err(|e| CliError::Other(format!("failed to fetch relay info document: {e}")))?;
    let nip11: serde_json::Value = serde_json::from_str(&nip11_raw)
        .map_err(|e| CliError::Other(format!("relay info document is not valid JSON: {e}")))?;
    let self_hex = nip11
        .get("self")
        .and_then(|v| v.as_str())
        .ok_or_else(|| CliError::Other("relay info document missing 'self' field".into()))?;
    // Validate self is a 64-hex pubkey.
    if self_hex.len() != 64 || !self_hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(CliError::Other(format!(
            "relay 'self' field is not a valid 64-hex pubkey: {self_hex}"
        )));
    }

    // Query for the archived-identities list.
    let filter = json!({"kinds": [KIND_IA_ARCHIVED_LIST], "authors": [self_hex], "limit": 1});
    let raw = client
        .query(&filter)
        .await
        .map_err(|e| CliError::Other(format!("failed to query archived-identities list: {e}")))?;
    let events: Vec<serde_json::Value> = serde_json::from_str(&raw)
        .map_err(|e| CliError::Other(format!("invalid query response: {e}")))?;

    // State 1: no events.
    if events.is_empty() {
        println!("{}", json!({"archived": []}));
        return Ok(());
    }

    // State 2 or 3: verify the first event.
    let raw_event = events.into_iter().next().unwrap();
    let event: nostr::Event = serde_json::from_value(raw_event)
        .map_err(|e| CliError::Other(format!("archived-identities event is malformed: {e}")))?;

    // kind must be 13535
    if event.kind != nostr::Kind::Custom(KIND_IA_ARCHIVED_LIST as u16) {
        return Err(CliError::Other(format!(
            "archived-identities event has wrong kind: {}",
            event.kind.as_u16()
        )));
    }

    // author must match nip11 self
    if event.pubkey.to_hex() != self_hex {
        return Err(CliError::Other(format!(
            "archived-identities event author {} does not match relay self {}",
            event.pubkey.to_hex(),
            self_hex
        )));
    }

    // must have exactly one ["-"] tag (NIP-70)
    let nip70_count = event
        .tags
        .iter()
        .filter(|t| {
            let s = t.as_slice();
            s.len() == 1 && s[0] == "-"
        })
        .count();
    if nip70_count != 1 {
        return Err(CliError::Other(format!(
            "archived-identities event must have exactly one NIP-70 '-' tag, found {nip70_count}"
        )));
    }

    // verify event id and signature
    event.verify().map_err(|e| {
        CliError::Other(format!(
            "archived-identities event failed cryptographic verification: {e}"
        ))
    })?;

    // Collect valid hex64 `p` tag values.
    let archived: Vec<&str> = event
        .tags
        .iter()
        .filter_map(|t| {
            let s = t.as_slice();
            if s.first().map(String::as_str) == Some("p") {
                let pk = s.get(1).map(String::as_str)?;
                if pk.len() == 64 && pk.chars().all(|c| c.is_ascii_hexdigit()) {
                    return Some(pk);
                }
            }
            None
        })
        .collect();

    println!("{}", json!({"archived": archived}));
    Ok(())
}
