//! The store's tickets (`@amberite/contracts/tickets`). The store checks them itself, with the
//! backend's keys, so it stays the authority on what it serves. Each route takes one kind, and a
//! ticket names one version.

use rsfx::schema::Schema;
use serde::de::DeserializeOwned;
use shared::Hash;

use crate::{
    Audience, FetchTicket, PullTicket, StoreTicket, TICKET_ISSUER,
    TicketCommon, TicketKind, TicketProblem, TicketRefused,
    keys::{Keys, LEEWAY_S, Persist},
};

/// A ticket for one version, of one kind.
pub trait Ticket: Schema + DeserializeOwned + 'static {
    const KIND: TicketKind;
}

impl Ticket for StoreTicket {
    const KIND: TicketKind = TicketKind::Store;
}

impl Ticket for FetchTicket {
    const KIND: TicketKind = TicketKind::Fetch;
}

impl Ticket for PullTicket {
    const KIND: TicketKind = TicketKind::Pull;
}

fn refused(
    problem: TicketProblem,
    message: impl Into<String>,
) -> TicketRefused {
    TicketRefused {
        problem,
        message: message.into(),
    }
}

fn invalid(message: impl Into<String>) -> TicketRefused {
    refused(TicketProblem::Invalid, message)
}

/// The claims of `authorization`'s bearer ticket, required to be a `T`, for this Core, for
/// `root`, and current at `now`.
pub async fn verify<T: Ticket>(
    keys: &Keys<impl Persist>,
    authorization: Option<&str>,
    core_id: &str,
    root: &Hash,
    now: i64,
) -> Result<T, TicketRefused> {
    let ticket = authorization
        .and_then(|value| value.strip_prefix("Bearer "))
        .ok_or_else(|| {
            refused(TicketProblem::Missing, "This needs a ticket.")
        })?;
    let value = keys.verify(ticket).await.map_err(invalid)?;
    let common: TicketCommon = rsfx::schema::decode(value.clone())
        .map_err(|_| invalid("The ticket's claims are unreadable."))?;
    if common.iss != TICKET_ISSUER {
        return Err(invalid("The ticket is from another issuer."));
    }
    if common.kind != T::KIND {
        return Err(refused(
            TicketProblem::WrongKind,
            format!(
                "This needs a {} ticket.",
                format!("{:?}", T::KIND).to_lowercase()
            ),
        ));
    }
    let for_core = match &common.aud {
        Audience::String(one) => one == core_id,
        Audience::Array(many) => many.iter().any(|id| id == core_id),
    };
    if !for_core {
        return Err(refused(
            TicketProblem::WrongCore,
            "The ticket is for another Core.",
        ));
    }
    if common.iat > now + LEEWAY_S {
        return Err(invalid(
            "The ticket is from the future: the clock on this Core's machine is behind.",
        ));
    }
    if now > common.exp + LEEWAY_S {
        return Err(refused(
            TicketProblem::Expired,
            "The ticket expired. Get a new one.",
        ));
    }
    if common.root != Some(root.to_string()) {
        return Err(invalid("The ticket is for another version."));
    }
    rsfx::schema::decode(value)
        .map_err(|_| invalid("The ticket is missing what its kind needs."))
}

/// Tickets as the backend signs them, for tests.
#[cfg(test)]
pub mod test_support {
    use serde_json::{Value, json};

    use crate::{TICKET_ISSUER, keys::test_support::Signer};

    /// A ticket of `kind` for `root` on `aud`, issued at `iat` and good for an hour, with
    /// `extra` claims.
    pub fn ticket(
        signer: &Signer,
        kind: &str,
        aud: Value,
        root: &str,
        iat: i64,
        extra: Value,
    ) -> String {
        let mut claims = json!({
            "iss": TICKET_ISSUER,
            "kind": kind,
            "aud": aud,
            "root": root,
            "iat": iat,
            "exp": iat + 3600,
            "jti": uuid::Uuid::new_v4().to_string(),
        });
        if let (Some(claims), Value::Object(extra)) =
            (claims.as_object_mut(), extra)
        {
            claims.extend(extra);
        }
        signer.sign(&claims)
    }
}

#[cfg(test)]
mod tests {
    use rsfx::http::HttpClient;
    use serde_json::json;

    use super::{test_support::ticket, *};
    use crate::keys::{JsonFile, load_file, test_support::Signer};

    const NOW: i64 = 1_800_000_000;

    async fn keys(signer: &Signer) -> (tempfile::TempDir, Keys<JsonFile>) {
        let dir = tempfile::tempdir().unwrap();
        let keys =
            load_file(dir.path().join("keys.json"), HttpClient::new(), None);
        keys.set(&signer.public_keys()).await;
        (dir, keys)
    }

    fn root() -> Hash {
        Hash::parse(&"a".repeat(64)).unwrap()
    }

    async fn check<T: Ticket>(
        keys: &Keys<JsonFile>,
        ticket: &str,
        root: &Hash,
        now: i64,
    ) -> Result<T, TicketRefused> {
        verify::<T>(keys, Some(&format!("Bearer {ticket}")), "core", root, now)
            .await
    }

    async fn problem<T: Ticket + std::fmt::Debug>(
        keys: &Keys<JsonFile>,
        ticket: &str,
        now: i64,
    ) -> TicketProblem {
        check::<T>(keys, ticket, &root(), now)
            .await
            .unwrap_err()
            .problem
    }

    #[tokio::test]
    async fn each_kind_verifies_only_on_its_routes() {
        let signer = Signer::new("k1");
        let (_dir, keys) = keys(&signer).await;
        let root = root();
        let store = ticket(
            &signer,
            "store",
            json!("core"),
            &root.to_string(),
            NOW,
            json!({ "bytes": 10 }),
        );
        let claims = check::<StoreTicket>(&keys, &store, &root, NOW)
            .await
            .unwrap();
        assert_eq!(claims.bytes, 10);
        assert_eq!(
            problem::<FetchTicket>(&keys, &store, NOW).await,
            TicketProblem::WrongKind
        );
        let fetch = ticket(
            &signer,
            "fetch",
            json!(["other", "core"]),
            &root.to_string(),
            NOW,
            json!({}),
        );
        assert!(
            check::<FetchTicket>(&keys, &fetch, &root, NOW)
                .await
                .is_ok()
        );
        assert_eq!(
            problem::<StoreTicket>(&keys, &fetch, NOW).await,
            TicketProblem::WrongKind
        );
        let session = signer.sign(&json!({
            "iss": TICKET_ISSUER, "kind": "session", "sub": "u", "aud": "core",
            "iat": NOW, "exp": NOW + 300, "jti": "j",
        }));
        assert_eq!(
            problem::<FetchTicket>(&keys, &session, NOW).await,
            TicketProblem::WrongKind
        );
        assert_eq!(
            verify::<FetchTicket>(&keys, None, "core", &root, NOW)
                .await
                .unwrap_err()
                .problem,
            TicketProblem::Missing
        );
    }

    #[tokio::test]
    async fn core_root_time_and_contents_are_checked() {
        let signer = Signer::new("k1");
        let (_dir, keys) = keys(&signer).await;
        let root = root().to_string();
        let other_core =
            ticket(&signer, "fetch", json!(["other"]), &root, NOW, json!({}));
        assert_eq!(
            problem::<FetchTicket>(&keys, &other_core, NOW).await,
            TicketProblem::WrongCore
        );
        let other_root = ticket(
            &signer,
            "fetch",
            json!("core"),
            &"b".repeat(64),
            NOW,
            json!({}),
        );
        assert_eq!(
            problem::<FetchTicket>(&keys, &other_root, NOW).await,
            TicketProblem::Invalid
        );
        let fetch =
            ticket(&signer, "fetch", json!("core"), &root, NOW, json!({}));
        assert!(
            check::<FetchTicket>(
                &keys,
                &fetch,
                &Hash::parse(&root).unwrap(),
                NOW + 3660
            )
            .await
            .is_ok()
        );
        assert_eq!(
            problem::<FetchTicket>(&keys, &fetch, NOW + 3661).await,
            TicketProblem::Expired
        );
        assert_eq!(
            problem::<FetchTicket>(&keys, &fetch, NOW - 61).await,
            TicketProblem::Invalid
        );
        let no_bytes =
            ticket(&signer, "store", json!("core"), &root, NOW, json!({}));
        assert_eq!(
            problem::<StoreTicket>(&keys, &no_bytes, NOW).await,
            TicketProblem::Invalid
        );
        let no_source_ticket = ticket(
            &signer,
            "pull",
            json!("core"),
            &root,
            NOW,
            json!({ "source": { "core": { "address": "https://203.0.113.1:1", "certFingerprint": "00" } } }),
        );
        assert_eq!(
            problem::<PullTicket>(&keys, &no_source_ticket, NOW).await,
            TicketProblem::Invalid
        );
        let stranger = Signer::new("k1");
        let forged =
            ticket(&stranger, "fetch", json!("core"), &root, NOW, json!({}));
        assert_eq!(
            problem::<FetchTicket>(&keys, &forged, NOW).await,
            TicketProblem::Invalid
        );
    }
}
