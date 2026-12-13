//! What each kind of instance does its own way. The engine answers every instance call; where a
//! player's instance and a server differ, it asks the implementation for the instance's kind
//! ([`Kinds::of`]). Both live in this crate for now, behind [`Kind`], so moving each into a
//! crate of its own changes where they are built, not how they are called.

mod client;
mod server;

use futures::future::BoxFuture;
use tokio::sync::MutexGuard;

use crate::{Engine, sandbox::Folder};

rsfx::import!({ InstanceKind, NotForThisKind } from "@amberite/contracts/engine");

/// One kind of instance, as the engine calls it.
pub(crate) trait Kind: Send + Sync {
    /// Whether the instance is one a player launches, with singleplayer worlds and a server list
    /// of its own.
    fn is_played(&self) -> bool;

    /// A path the caller sent to the Files tab, checked as this kind reads it: `None` is the
    /// instance's own folder.
    fn file_path(&self, path: &str) -> Result<Option<String>, BadPath>;

    /// What the Files tab may not change in the instance's folder.
    fn file_guard<'a>(
        &'a self,
        engine: &'a Engine,
        instance_id: &'a str,
        folder: &'a Folder,
    ) -> BoxFuture<'a, crate::Result<Box<dyn FileGuard>>>;

    /// A lock a change to the instance's files holds besides the instance's own.
    fn file_lock<'a>(
        &'a self,
        engine: &'a Engine,
    ) -> BoxFuture<'a, Option<MutexGuard<'a, ()>>>;
}

/// The path is not one inside the instance's folder.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct BadPath;

/// What a kind keeps the Files tab from changing.
pub(crate) trait FileGuard: Send {
    /// Refuse an explicit change at `path`.
    fn edit(&self, folder: &Folder, path: &str) -> Result<(), Refusal>;

    /// Whether a file placed in bulk, from an upload or a zip, leaves `path` as it is.
    fn keeps(&self, folder: &Folder, path: &str) -> bool;
}

/// Why a [`FileGuard`] refuses a change.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Refusal {
    ManagedByContent,
    Link,
}

/// The implementation of each kind.
pub(crate) struct Kinds {
    client: Box<dyn Kind>,
    server: Box<dyn Kind>,
}

impl Default for Kinds {
    fn default() -> Self {
        Self {
            client: Box::new(client::Client),
            server: Box::new(server::Server),
        }
    }
}

impl Kinds {
    pub(crate) fn of(&self, kind: &InstanceKind) -> &dyn Kind {
        match kind {
            InstanceKind::Client { .. } => &*self.client,
            InstanceKind::Server { .. } => &*self.server,
        }
    }
}

impl Engine {
    /// The kind of the instance `_id`. Every instance of an engine is its side's kind today; one
    /// engine holding both stores it with the instance.
    pub(crate) fn kind_of(&self, _id: &str) -> InstanceKind {
        match self.side {
            contracts::Side::Client => InstanceKind::Client {},
            contracts::Side::Server => InstanceKind::Server {},
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_kind_reads_a_path_its_own_way() {
        let kinds = Kinds::default();
        let client = kinds.of(&InstanceKind::Client {});
        let server = kinds.of(&InstanceKind::Server {});
        // A name Windows reserves is a file on a player's computer, but a server's paths name
        // the same file on every OS.
        assert_eq!(client.file_path("con.txt"), Ok(Some("con.txt".into())));
        assert_eq!(server.file_path("con.txt"), Err(BadPath));
        for kind in [client, server] {
            assert_eq!(kind.file_path("/"), Ok(None));
            assert_eq!(kind.file_path("../up"), Err(BadPath));
        }
    }

    #[test]
    fn a_call_one_kind_does_not_do_names_the_kind() {
        // What an implementation answers for a call only the other kind does.
        let error = NotForThisKind {
            instance_id: "a".into(),
            kind: InstanceKind::Server {},
            operation: "Launch".into(),
        };
        let json = serde_json::to_value(&error).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "_tag": "NotForThisKind",
                "instanceId": "a",
                "kind": { "_tag": "Server" },
                "operation": "Launch",
            })
        );
    }
}
