use super::list_content;
use crate::state::{ContentSourceKind as Source, Engine, ProjectType as Kind};

rsfx::import!({
    ContentRow, ContentSourceKind, EmbeddedMetadata, ProjectType
} from "@amberite/contracts/engine");

/// The instance's content outside its linked modpack, by Modrinth ids, as its live list holds it.
pub(crate) async fn list_content_rows(
    instance_id: &str,
    state: &Engine,
) -> crate::Result<Vec<ContentRow>> {
    let (resolved, files) = list_content::content_scope(
        instance_id,
        None,
        None,
        false,
        list_content::ContentReadMode::Indexed,
        state,
    )
    .await?;
    let embedded_metadata =
        super::embedded_content_metadata::resolve_embedded_content_metadata(
            &resolved.instance,
            resolved.content_set.loader,
            &files,
            state,
        )
        .await?;
    let modified =
        list_content::modification_times(&resolved.instance, &files, state)
            .await?;
    let sides =
        list_content::server_sides(&resolved.instance.id, state).await?;
    // A Core's own paths mean nothing to the App that reads its list.
    let local = state.side != shared::Side::Server;
    let enabled = |path: &str, on_disk| {
        sides
            .as_ref()
            .map_or(on_disk, |sides| sides.enabled(path, on_disk))
    };
    let mut rows = files
        .into_iter()
        .zip(modified)
        .map(|((path, file), modified)| ContentRow {
            server: sides.as_ref().map(|sides| sides.of(&path, file.enabled)),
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
            project_id: file.metadata.as_ref().map(|m| m.project_id.clone()),
            version_id: file.metadata.map(|m| m.version_id),
            project_type: file.project_type.into(),
            update_version_id: file.update_version_id,
            modified,
            source_kind: file.source_kind.map(Into::into),
        })
        .collect::<Vec<_>>();
    state
        .hooks()
        .decorate_content(state, instance_id, &mut rows)
        .await?;
    Ok(rows)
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
