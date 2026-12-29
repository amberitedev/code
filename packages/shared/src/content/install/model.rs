use chrono::{DateTime, Utc};

use super::ResolutionPreferences;
use crate::content::ContentType;

#[derive(Clone, Debug)]
pub struct ResolveContentRequest {
    pub project_id: String,
    pub version_id: Option<String>,
    pub content_type: ContentType,
    pub selected: ResolutionPreferences,
    pub target: ResolutionPreferences,
    pub existing_project_ids: Vec<String>,
    /// Least stable version type to prefer when choosing versions. Less stable versions are only
    /// chosen when nothing within the channel matches. `None` allows every version type.
    pub update_channel: Option<VersionType>,
}

/// Release stability of a version, ordered from most to least stable.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum VersionType {
    #[default]
    Release,
    Beta,
    Alpha,
}

impl VersionType {
    pub const ALL: [Self; 3] = [Self::Release, Self::Beta, Self::Alpha];
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Version {
    pub id: String,
    pub project_id: String,
    pub date_published: DateTime<Utc>,
    pub version_type: VersionType,
    pub dependencies: Vec<Dependency>,
    pub game_versions: Vec<String>,
    pub loaders: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Dependency {
    pub version_id: Option<String>,
    pub project_id: Option<String>,
    pub file_name: Option<String>,
    pub dependency_type: DependencyType,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DependencyType {
    Required,
    Optional,
    Incompatible,
    Embedded,
}
