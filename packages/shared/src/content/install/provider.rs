use super::{ResolveError, Version};

pub trait ContentMetadataProvider: Send {
    fn get_version(
        &mut self,
        version_id: &str,
    ) -> impl Future<Output = Result<Option<Version>, ResolveError>> + Send;

    fn get_project_versions(
        &mut self,
        project_id: &str,
    ) -> impl Future<Output = Result<Vec<Version>, ResolveError>> + Send;
}
