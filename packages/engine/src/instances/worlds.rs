//! A player's instance's singleplayer worlds and its server list.

mod error;
mod rows;
mod saves;
mod server_lists;

use std::cmp::Reverse;
use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use futures::Stream;
use rsfx::rpc::Failure;
use rsfx::schema::DateTimeUtc;
use rsfx::sql_sqlite::SqliteClient;
use tokio::task::JoinSet;
use tracing::Instrument;
use url::Url;

pub use self::error::WorldsError;
use self::rows::AttachedWorldData;
use self::saves::SavedWorld;
pub(crate) use self::server_lists::LocalServerLists;
pub use self::server_lists::{ServerJoins, ServerLists};
use crate::api::server_list::{self, ServerRecord};
use crate::changes::{self, keys};
use crate::failure::defect;
use crate::server_address::parse_server_address;
use crate::state::instances::RecordError;
use crate::state::instances::adapters::sqlite::instance_rows;
use crate::state::instances::commands::set_applied_content_set_protocol_version;
use crate::state::{InstanceInstallStage, InstanceMetadata, ServerJoin};
use crate::util::io;
use crate::util::protocol_version::{OLD_PROTOCOL_VERSIONS, ProtocolVersion};

rsfx::import!({
    DisplayStatus, InstanceWorld, InvalidWorld, InvalidWorldName, ServerPackStatus, ServerSource,
    SingleplayerWorld, WorldInUse, WorldKind, WorldNotFound, WorldType,
} from "@amberite/contracts/engine");

#[derive(Clone)]
pub struct Worlds {
    pool: SqliteClient,
    instances_dir: PathBuf,
    lists: Arc<dyn ServerLists>,
}

impl Worlds {
    pub(crate) fn new(
        pool: SqliteClient,
        instances_dir: PathBuf,
        lists: Arc<dyn ServerLists>,
    ) -> Self {
        Self {
            pool,
            instances_dir,
            lists,
        }
    }

    pub fn lists(&self) -> &dyn ServerLists {
        &*self.lists
    }

    /// The instance's worlds and servers, now and again after each change to the instance or them.
    /// `None` once the instance is gone. An error ends the stream.
    pub(crate) fn watch(
        &self,
        instance_id: &str,
    ) -> impl Stream<Item = Result<Option<Vec<InstanceWorld>>, WorldsError>>
    + Send
    + use<> {
        let (worlds, id) = (self.clone(), instance_id.to_owned());
        self.pool.reactive(
            [keys::instance(instance_id), keys::worlds(instance_id)],
            move || {
                let (worlds, id) = (worlds.clone(), id.clone());
                async move {
                    let path = instance_rows::get_instance_path_by_id(
                        &id,
                        &worlds.pool,
                    )
                    .await?;
                    let Some(path) = path else {
                        return Ok(None);
                    };
                    let joins = worlds.lists.server_joins(&id).await?;
                    let folder =
                        io::canonicalize(worlds.instances_dir.join(path))?;
                    worlds.list(&id, &folder, Some(&joins)).await.map(Some)
                }
            },
        )
    }

    /// The worlds and servers played last across every instance, each with its instance's id. A
    /// hidden one is left out. `joins` holds each instance's [`ServerJoins`] by its id.
    pub async fn recent(
        &self,
        limit: usize,
        joins: &HashMap<String, ServerJoins>,
    ) -> Result<Vec<(String, InstanceWorld)>, WorldsError> {
        let mut instances = crate::state::list_instances(&self.pool).await?;
        instances.sort_by_key(|x| Reverse(x.instance.last_played));

        let mut result = Vec::with_capacity(limit);
        let mut least_recent_time = None;
        for InstanceMetadata { instance, .. } in instances {
            if result.len() >= limit
                && instance.last_played.map(DateTimeUtc::from)
                    < least_recent_time
            {
                break;
            }
            let folder = self.instances_dir.join(&instance.path);
            let worlds = self
                .list(&instance.id, &folder, joins.get(&instance.id))
                .await;
            let worlds = match worlds {
                Ok(worlds) => worlds,
                Err(error) => {
                    tracing::error!(
                        "Failed to get worlds for instance {}: {error}",
                        instance.id,
                    );
                    continue;
                }
            };
            for world in worlds {
                let is_older = least_recent_time.is_none()
                    || world.last_played < least_recent_time;
                if result.len() >= limit && is_older {
                    continue;
                }
                if world.display_status == DisplayStatus::Hidden {
                    continue;
                }
                if is_older {
                    least_recent_time = world.last_played;
                }
                result.push((instance.id.clone(), world));
            }
            if result.len() > limit {
                result.sort_by_key(|(_, world)| Reverse(world.last_played));
                result.truncate(limit);
            }
        }

        if result.len() <= limit {
            result.sort_by_key(|(_, world)| Reverse(world.last_played));
        }
        Ok(result)
    }

    pub(crate) async fn singleplayer<E>(
        &self,
        instance_id: &str,
        world: &str,
    ) -> Result<SingleplayerWorld, Failure<E>>
    where
        E: From<InvalidWorldName> + From<WorldNotFound> + From<InvalidWorld>,
    {
        let mut world = self.saved(instance_id, world).await?.read().await?;
        let attached = AttachedWorldData::get_for_world(
            instance_id,
            &WorldType::Singleplayer,
            &world.path,
            &self.pool,
        )
        .await
        .map_err(defect)?;
        if let Some(attached) = attached {
            world.display_status = attached.display_status;
        }
        Ok(world)
    }

    /// `world_id` is a singleplayer world's folder or a server's address.
    pub(crate) async fn set_display_status(
        &self,
        instance_id: &str,
        world_type: &WorldType,
        world_id: &str,
        display_status: &DisplayStatus,
    ) -> Result<(), WorldsError> {
        rows::set_display_status(
            instance_id,
            world_type,
            world_id,
            display_status,
            &self.pool,
        )
        .await?;
        changes::worlds(&self.pool, instance_id);
        Ok(())
    }

    pub(crate) async fn delete<E>(
        &self,
        instance_id: &str,
        world: &str,
    ) -> Result<(), Failure<E>>
    where
        E: From<InvalidWorldName> + From<WorldNotFound> + From<WorldInUse>,
    {
        self.saved(instance_id, world).await?.delete().await?;
        changes::worlds(&self.pool, instance_id);
        Ok(())
    }

    pub(crate) async fn rename<E>(
        &self,
        instance_id: &str,
        world: &str,
        name: &str,
    ) -> Result<(), Failure<E>>
    where
        E: From<InvalidWorldName>
            + From<WorldNotFound>
            + From<WorldInUse>
            + From<InvalidWorld>,
    {
        self.saved(instance_id, world).await?.rename(name).await?;
        changes::worlds(&self.pool, instance_id);
        Ok(())
    }

    pub(crate) async fn reset_icon<E>(
        &self,
        instance_id: &str,
        world: &str,
    ) -> Result<(), Failure<E>>
    where
        E: From<InvalidWorldName> + From<WorldNotFound>,
    {
        let world = self.saved(instance_id, world).await?;
        world.reset_icon().await.map_err(defect)?;
        changes::worlds(&self.pool, instance_id);
        Ok(())
    }

    /// Zips the world into the instance's `backups` folder and returns the zip's size.
    pub(crate) async fn backup<E>(
        &self,
        instance_id: &str,
        world: &str,
    ) -> Result<u64, Failure<E>>
    where
        E: From<InvalidWorldName> + From<WorldNotFound> + From<WorldInUse>,
    {
        self.saved(instance_id, world).await?.backup().await
    }

    /// The world left `saves`, so what was remembered of it goes too.
    pub(crate) async fn forget_singleplayer(
        &self,
        instance_id: &str,
        world: &str,
    ) -> Result<(), WorldsError> {
        AttachedWorldData::remove_for_world(
            instance_id,
            &WorldType::Singleplayer,
            world,
            &self.pool,
        )
        .await?;
        Ok(())
    }

    /// Adds a server and returns its place in the list.
    pub async fn add_server(
        &self,
        instance_id: &str,
        name: String,
        address: String,
        pack_status: ServerPackStatus,
        project_id: Option<String>,
        content_kind: Option<String>,
    ) -> Result<usize, WorldsError> {
        let (instance, file) = self.server_list(instance_id).await?;
        let data = server_list::server_data(
            name,
            address.clone(),
            accept_textures(&pack_status),
        );
        let server_id = self.lists.add_server(&instance, &file, data).await?;
        let index = self
            .lists
            .list_servers(&instance, &file)
            .await?
            .iter()
            .position(|server| server.id == server_id)
            .unwrap_or(0);

        if let Some(project_id) = &project_id {
            rows::set_project_id(
                instance_id,
                &WorldType::Server,
                &address,
                project_id,
                &self.pool,
            )
            .await?;
        }
        if let Some(content_kind) = &content_kind {
            rows::set_content_kind(
                instance_id,
                &WorldType::Server,
                &address,
                content_kind,
                &self.pool,
            )
            .await?;
        }

        changes::worlds(&self.pool, instance_id);
        Ok(index)
    }

    /// Adds a server a linked server project needs, unless one at its address is listed.
    pub async fn ensure_managed_server(
        &self,
        instance_id: &str,
        name: String,
        address: String,
    ) -> Result<(), WorldsError> {
        let (instance, file) = self.server_list(instance_id).await?;
        let data = server_list::server_data(name, address, None);
        self.lists
            .ensure_managed_server(&instance, &file, data)
            .await?;
        changes::worlds(&self.pool, instance_id);
        Ok(())
    }

    pub(crate) async fn edit_server(
        &self,
        instance_id: &str,
        index: usize,
        name: String,
        address: String,
        pack_status: ServerPackStatus,
    ) -> Result<(), WorldsError> {
        let (instance, file) = self.server_list(instance_id).await?;
        self.lists
            .update_server(
                &instance,
                &file,
                index,
                name,
                address,
                accept_textures(&pack_status),
            )
            .await?;
        changes::worlds(&self.pool, instance_id);
        Ok(())
    }

    pub async fn remove_server(
        &self,
        instance_id: &str,
        index: usize,
    ) -> Result<(), WorldsError> {
        let (instance, file) = self.server_list(instance_id).await?;
        self.lists.remove_server(&instance, &file, index).await?;
        changes::worlds(&self.pool, instance_id);
        Ok(())
    }

    /// Has the host record `join`, then reports it.
    pub(crate) async fn record_join(
        &self,
        instance_id: &str,
        join: ServerJoin,
    ) {
        self.lists
            .record_join(instance_id, &join.host, join.port, join.time)
            .await;
        changes::worlds(&self.pool, instance_id);
    }

    /// The protocol the instance's game speaks. `None` until the instance is installed, and for a
    /// game that does not say. `installed` reads it from the installed game, for a version no one
    /// has asked about yet.
    pub(crate) async fn protocol_version<E, F>(
        &self,
        instance_id: &str,
        installed: impl FnOnce(InstanceMetadata) -> F,
    ) -> Result<Option<ProtocolVersion>, Failure<E>>
    where
        F: Future<Output = Result<Option<u32>, Failure<E>>>,
    {
        let metadata = self.metadata(instance_id).await.map_err(defect)?;
        if metadata.instance.install_stage != InstanceInstallStage::Installed {
            return Ok(None);
        }
        let content = &metadata.applied_content_set;
        if let Some(version) = content.protocol_version {
            return Ok(Some(ProtocolVersion::modern(version)));
        }
        if let Some(version) = OLD_PROTOCOL_VERSIONS.get(&content.game_version)
        {
            return Ok(Some(*version));
        }
        let version = installed(metadata).await?;
        if version.is_some() {
            set_applied_content_set_protocol_version(
                instance_id,
                version,
                &self.pool,
            )
            .await
            .map_err(defect)?;
        }
        Ok(version.map(ProtocolVersion::modern))
    }

    #[tracing::instrument(
        name = "worlds_instance",
        skip_all,
        fields(instance_id)
    )]
    async fn list(
        &self,
        instance_id: &str,
        folder: &Path,
        joins: Option<&ServerJoins>,
    ) -> Result<Vec<InstanceWorld>, WorldsError> {
        let instance = self.metadata(instance_id).await?;
        let mut worlds = singleplayer_worlds(folder).await?;
        let servers = self
            .lists
            .list_servers(&instance, &self.servers_file(&instance))
            .await?;
        // A hidden server is one joined by its address alone.
        worlds.extend(
            servers
                .into_iter()
                .enumerate()
                .filter(|(_, server)| !server.hidden())
                .map(|(index, server)| server_row(index, server, joins)),
        );

        let attached =
            AttachedWorldData::get_all_for_instance(instance_id, &self.pool)
                .await?;
        for world in &mut worlds {
            let key = match &world.kind {
                WorldKind::Singleplayer { path, .. } => {
                    (WorldType::Singleplayer, path.clone())
                }
                WorldKind::Server { address, .. } => {
                    (WorldType::Server, address.clone())
                }
            };
            let Some(data) = attached.get(&key) else {
                continue;
            };
            world.display_status = data.display_status.clone();
            if let WorldKind::Server {
                project_id,
                content_kind,
                ..
            } = &mut world.kind
            {
                project_id.clone_from(&data.project_id);
                content_kind.clone_from(&data.content_kind);
            }
        }
        Ok(worlds)
    }

    async fn saved<E>(
        &self,
        instance_id: &str,
        world: &str,
    ) -> Result<SavedWorld, Failure<E>>
    where
        E: From<InvalidWorldName> + From<WorldNotFound>,
    {
        let instance = self.metadata(instance_id).await.map_err(defect)?;
        SavedWorld::find(self.instances_dir.join(instance.instance.path), world)
    }

    /// The instance, and its `servers.dat`.
    async fn server_list(
        &self,
        instance_id: &str,
    ) -> Result<(InstanceMetadata, PathBuf), WorldsError> {
        let instance = self.metadata(instance_id).await?;
        let file = self.servers_file(&instance);
        Ok((instance, file))
    }

    fn servers_file(&self, instance: &InstanceMetadata) -> PathBuf {
        self.instances_dir
            .join(&instance.instance.path)
            .join(server_list::SERVERS_FILE)
    }

    async fn metadata(
        &self,
        instance_id: &str,
    ) -> Result<InstanceMetadata, WorldsError> {
        let instance =
            crate::state::get_instance(instance_id, &self.pool).await?;
        Ok(instance.ok_or(RecordError::NoInstance)?)
    }
}

/// Every world in the instance's folder. One that cannot be read is left out.
async fn singleplayer_worlds(
    instance: &Path,
) -> Result<Vec<InstanceWorld>, WorldsError> {
    let mut worlds = Vec::new();
    let saves = instance.join("saves");
    if !saves.exists() {
        return Ok(worlds);
    }
    let mut entries = io::read_dir(&saves).await?;
    let mut tasks = JoinSet::new();
    while let Some(entry) = entries.next_entry().await? {
        let folder = entry.path();
        if !folder.join("level.dat").exists() {
            continue;
        }
        tasks.spawn(saves::read(folder).in_current_span());
    }
    while let Some(result) = tasks.join_next().await {
        match result {
            Ok(Ok(world)) => worlds.push(singleplayer_row(world)),
            Ok(Err(error)) => {
                tracing::warn!("Skipping unreadable world: {error}");
            }
            Err(error) => {
                tracing::warn!("World read task panicked: {error}");
            }
        }
    }
    Ok(worlds)
}

fn singleplayer_row(world: SingleplayerWorld) -> InstanceWorld {
    let SingleplayerWorld {
        name,
        path,
        last_played,
        icon,
        display_status,
        game_mode,
        hardcore,
        locked,
    } = world;
    InstanceWorld {
        key: format!("singleplayer:{path}"),
        name,
        last_played,
        icon,
        display_status,
        kind: WorldKind::Singleplayer {
            path,
            game_mode,
            hardcore,
            locked,
        },
    }
}

fn server_row(
    index: usize,
    server: ServerRecord,
    joins: Option<&ServerJoins>,
) -> InstanceWorld {
    let address = server.address();
    let last_played = joins.and_then(|joins| {
        let (host, port) = parse_server_address(&address).ok()?;
        joins.get(&(host.to_owned(), port)).copied()
    });
    let icon = server
        .icon()
        .and_then(|icon| {
            Url::parse(&format!("data:image/png;base64,{icon}")).ok()
        })
        .map(Into::into);
    let source = match server.source {
        server_list::ServerSource::UserSynced => ServerSource::UserSynced,
        server_list::ServerSource::Modpack => ServerSource::Modpack,
        server_list::ServerSource::LinkedServerProject => {
            ServerSource::LinkedServerProject
        }
        server_list::ServerSource::LocalDesynced => ServerSource::LocalDesynced,
    };
    InstanceWorld {
        key: format!("server:{index}"),
        name: server.name(),
        last_played: last_played.map(Into::into),
        icon,
        display_status: DisplayStatus::Normal,
        kind: WorldKind::Server {
            index: u32::try_from(index).unwrap_or(u32::MAX),
            pack_status: match server.accept_textures() {
                Some(true) => ServerPackStatus::Enabled,
                Some(false) => ServerPackStatus::Disabled,
                None => ServerPackStatus::Prompt,
            },
            // A server only this instance has gets a fresh id on every read.
            server_id: (source != ServerSource::LocalDesynced)
                .then_some(server.id),
            source,
            address,
            project_id: None,
            content_kind: None,
        },
    }
}

fn accept_textures(pack_status: &ServerPackStatus) -> Option<bool> {
    match pack_status {
        ServerPackStatus::Enabled => Some(true),
        ServerPackStatus::Disabled => Some(false),
        ServerPackStatus::Prompt => None,
    }
}
