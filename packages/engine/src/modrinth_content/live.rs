use super::ModrinthContent;
use super::list;
use crate::saved::Freshness;
use crate::state::{ContentSourceKind as Source, ProjectType as Kind};

rsfx::import!({
    ContentRow, ContentSourceKind, EmbeddedMetadata, ProjectType
} from "@amberite/contracts/engine");

impl ModrinthContent {
    /// The instance's content outside its linked modpack, by Modrinth ids, as its live list holds it.
    pub(crate) async fn list_content_rows(
        &self,
        instance_id: &str,
    ) -> crate::Result<Vec<ContentRow>> {
        let (resolved, files) = self
            .content_scope(
                instance_id,
                None,
                Freshness::Any,
                false,
                list::ContentReadMode::Indexed,
            )
            .await?;
        let embedded_metadata = self
            .files
            .resolve_embedded_content_metadata(
                &resolved.instance,
                resolved.content_set.loader,
                &files,
            )
            .await?;
        let (projects, versions) = list::modrinth_ids(&files);
        let names = self.installed.saved_metadata(projects, versions).await?;
        let modified =
            self.modification_times(&resolved.instance, &files).await?;
        let sides = self.server_sides(&resolved.instance).await?;
        // A Core's own paths mean nothing to the App that reads its list.
        let local = self.host == crate::Host::App;
        let enabled = |path: &str, on_disk| {
            sides
                .as_ref()
                .map_or(on_disk, |sides| sides.enabled(path, on_disk))
        };
        let mut rows = files
            .into_iter()
            .zip(modified)
            .map(|((path, file), modified)| ContentRow {
                saved: file.metadata.is_some().then(|| names.names(&file)),
                server: sides
                    .as_ref()
                    .map(|sides| sides.of(&path, file.enabled)),
                embedded_metadata: embedded_metadata.get(&file.hash).map(
                    |metadata| EmbeddedMetadata {
                        name: metadata.name.clone(),
                        version: metadata.version.clone(),
                        icon_path: metadata.icon_path.clone().filter(|_| local),
                    },
                ),
                synced_pack: None,
                enabled: enabled(&path, file.enabled),
                path,
                file_name: file.file_name,
                hash: file.hash,
                size: file.size,
                locked: file.locked,
                project_id: file
                    .metadata
                    .as_ref()
                    .map(|m| m.project_id.clone()),
                version_id: file.metadata.map(|m| m.version_id),
                project_type: file.project_type.into(),
                update_version_id: file.update_version_id,
                modified,
                source_kind: file.source_kind.map(Into::into),
            })
            .collect::<Vec<_>>();
        self.hooks.decorate_content(instance_id, &mut rows).await?;
        Ok(rows)
    }
}

impl From<Kind> for ProjectType {
    fn from(kind: Kind) -> Self {
        match kind {
            Kind::Mod => Self::Mod,
            Kind::DataPack => Self::Datapack,
            Kind::ResourcePack => Self::Resourcepack,
            Kind::ShaderPack => Self::Shaderpack,
            Kind::Plugin => Self::Plugin,
        }
    }
}

impl From<Source> for ContentSourceKind {
    fn from(kind: Source) -> Self {
        match kind {
            Source::Local => Self::Local,
            Source::ModrinthModpack => Self::ModrinthModpack,
            Source::ServerProject => Self::ServerProject,
            Source::ModrinthHosting => Self::ModrinthHosting,
            Source::ImportedModpack => Self::ImportedModpack,
            Source::SharedInstance => Self::SharedInstance,
        }
    }
}
