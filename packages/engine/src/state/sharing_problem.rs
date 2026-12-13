/// What a sharing call fails with that its caller can act on, besides what the backend refused.
/// It rides on an error as context, and `error.downcast_ref::<SharingProblem>()` finds it again.
/// Any other failure is a bug.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub enum SharingProblem {
    #[error("only the owner instance can manage shared instance users")]
    NotOwner,
    #[error("only shared instance members can unlink from shared instances")]
    NotMember,
    #[error("invite expiry must be between now and seven days")]
    InviteExpiry,
    #[error("invite max uses must be greater than zero")]
    InviteUses,
    #[error("enter a shared instance ID or invite link")]
    BadLink,
    #[error("no shared instance or invite has this ID")]
    LinkNotFound,
    #[error("you must unlink this modpack to share your instance")]
    ImportedModpack,
    #[error("server project instances can't be linked to a shared instance")]
    ServerProject,
    #[error("locked instances can't be linked to a shared instance")]
    Quarantined,
    #[error("the instance must finish installing before it can be linked")]
    NotInstalled,
    #[error("this instance is already linked to a shared instance")]
    AlreadyShared,
    #[error("this shared instance can't be relinked to this instance")]
    Blocked,
}
