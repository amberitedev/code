use super::instances::watcher::{
    FileWatcher, unwatch_instance_folder, watch_instance_folder,
};
use super::{Instance, InstanceHooks};
use crate::access::BoxFuture;
use crate::instances::InstanceHost;
use std::path::PathBuf;
use std::sync::Arc;

/// Watches the folders of instances, and asks the App or the Core.
pub(super) struct EngineHost {
    pub watcher: Arc<FileWatcher>,
    pub instances_dir: PathBuf,
    pub hooks: Arc<dyn InstanceHooks>,
}

impl InstanceHost for EngineHost {
    fn watch<'a>(&'a self, instance: &'a Instance) -> BoxFuture<'a, ()> {
        Box::pin(watch_instance_folder(
            instance,
            &self.watcher,
            &self.instances_dir,
        ))
    }

    fn unwatch<'a>(&'a self, instance: &'a Instance) -> BoxFuture<'a, ()> {
        Box::pin(unwatch_instance_folder(instance, &self.watcher))
    }

    fn removing<'a>(&'a self) -> BoxFuture<'a, Box<dyn Send + 'a>> {
        self.hooks.removing()
    }

    fn is_install(&self) -> bool {
        crate::install::control::is_install()
    }
}
