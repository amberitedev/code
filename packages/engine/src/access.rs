//! Who may call an engine RPC. The engine asks its host through [`Access`]; the App allows its
//! one local user everything, a Core lets in its owner only.

pub use futures::future::BoxFuture;
use rsfx::rpc::RpcContext;

rsfx::import!({ EngineError } from "@amberite/contracts/engine");

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Caller {
    /// The host's own user: the App's, or a Core's CLI on its local socket. Owns everything.
    Local,
    Session {
        id: String,
        user_id: String,
        /// The user owns the host.
        owner: bool,
    },
}

impl Caller {
    /// The signed-in user. `None` for the host's own local caller.
    pub fn user_id(&self) -> Option<&str> {
        match self {
            Self::Local => None,
            Self::Session { user_id, .. } => Some(user_id),
        }
    }

    pub fn is_owner(&self) -> bool {
        matches!(self, Self::Local | Self::Session { owner: true, .. })
    }
}

pub trait Access: Send + Sync + 'static {
    /// Who made `call`: from its connection, which the host's transport annotates, or from its
    /// headers.
    fn caller<'a>(
        &'a self,
        call: &'a RpcContext,
    ) -> BoxFuture<'a, Result<Caller, EngineError>>;

    /// Whether `caller` may use `instance`, or the whole engine when it is `None`.
    fn require<'a>(
        &'a self,
        caller: &'a Caller,
        instance: Option<&'a str>,
    ) -> BoxFuture<'a, Result<(), EngineError>>;

    /// Resolves once the session that made `call` ends, which ends its streams. Never, unless
    /// the host has sessions.
    fn ended(
        self: std::sync::Arc<Self>,
        _call: &RpcContext,
    ) -> BoxFuture<'static, ()> {
        Box::pin(std::future::pending())
    }
}
