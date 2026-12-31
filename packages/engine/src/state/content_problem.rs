use crate::instances::InstanceError;
use crate::instances::content::ContentError;

/// What a content call fails with that its caller can act on: [`ContentProblem::of`] finds it in an
/// error. Any other failure is a bug.
#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub enum ContentProblem {
    #[error("content in a quarantined instance cannot be changed")]
    Quarantined,
    #[error("content cannot be changed while the instance installs or updates")]
    Installing,
    #[error("shared instance managed content cannot be changed directly")]
    SharedManaged,
    #[error("frozen content cannot change versions; unfreeze it first")]
    Frozen,
    #[error("there is no such content file")]
    NotFound,
    #[error("this project cannot be updated")]
    NoUpdate,
    #[error("the content was changed or lost outside the app")]
    Damaged,
    #[error("Modrinth has no such project")]
    ProjectMissing,
    #[error("Modrinth has no such version")]
    VersionMissing,
    #[error("the instance follows no pack")]
    NoPack,
    #[error("the path is not inside the instance")]
    BadPath,
    #[error("the path is not an addon")]
    NotAnAddon,
    #[error("the server follows a shared instance")]
    FollowsShare,
}

impl ContentProblem {
    pub(crate) fn of(error: &crate::Error) -> Option<Self> {
        match (error.downcast_ref(), error.downcast_ref()) {
            (Some(ContentError::Problem(problem)), _)
            | (_, Some(InstanceError::Content(problem))) => Some(*problem),
            _ => error.downcast_ref().copied(),
        }
    }
}
