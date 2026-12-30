//! Who keeps an instance's server list.

use std::collections::HashMap;
use std::path::Path;

use chrono::{DateTime, Utc};
use quartz_nbt::NbtCompound;
use uuid::Uuid;

use crate::access::BoxFuture;
use crate::api::server_list::{self, DesyncServerMode, ServerRecord};
use crate::state::InstanceMetadata;

/// When this machine last joined each server of an instance, by host and port.
pub type ServerJoins = HashMap<(String, u16), DateTime<Utc>>;

/// The server lists of the players' instances. The App keeps them in sync with each other and
/// remembers what was joined; the defaults edit the instance's own `servers.dat`, which each call
/// that needs it gets as `file`, and remember nothing.
pub trait ServerLists: Send + Sync {
    /// When this machine last joined each server of the instance. The host keeps them.
    fn server_joins<'a>(
        &'a self,
        _instance_id: &'a str,
    ) -> BoxFuture<'a, crate::Result<ServerJoins>> {
        Box::pin(async { Ok(ServerJoins::new()) })
    }

    /// A game in the instance joined a server. The engine reports the join once this returns, so
    /// a list read on the report sees it.
    fn record_join<'a>(
        &'a self,
        _instance_id: &'a str,
        _host: &'a str,
        _port: u16,
        _time: DateTime<Utc>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }

    fn list_servers<'a>(
        &'a self,
        _instance: &'a InstanceMetadata,
        file: &'a Path,
    ) -> BoxFuture<'a, crate::Result<Vec<ServerRecord>>> {
        Box::pin(async move { server_list::list_local(file).await })
    }

    /// Adds a server and returns its id.
    fn add_server<'a>(
        &'a self,
        _instance: &'a InstanceMetadata,
        file: &'a Path,
        data: NbtCompound,
    ) -> BoxFuture<'a, crate::Result<String>> {
        Box::pin(async move {
            server_list::add_local(file, data).await?;
            Ok(Uuid::new_v4().to_string())
        })
    }

    /// Adds a server a linked server project needs, unless one at its address is listed.
    fn ensure_managed_server<'a>(
        &'a self,
        _instance: &'a InstanceMetadata,
        file: &'a Path,
        data: NbtCompound,
    ) -> BoxFuture<'a, crate::Result<()>> {
        Box::pin(async move {
            let address = server_list::server_identity_address(&data);
            let listed =
                server_list::read_servers(file).await?.iter().any(|server| {
                    server_list::server_identity_address(server) == address
                });
            if listed {
                return Ok(());
            }
            server_list::add_local(file, data).await
        })
    }

    fn update_server<'a>(
        &'a self,
        _instance: &'a InstanceMetadata,
        file: &'a Path,
        index: usize,
        name: String,
        address: String,
        accept_textures: Option<bool>,
    ) -> BoxFuture<'a, crate::Result<()>> {
        Box::pin(async move {
            server_list::update_local(
                file,
                index,
                name,
                address,
                accept_textures,
            )
            .await
        })
    }

    fn remove_server<'a>(
        &'a self,
        _instance: &'a InstanceMetadata,
        file: &'a Path,
        index: usize,
    ) -> BoxFuture<'a, crate::Result<()>> {
        Box::pin(async move { server_list::remove_local(file, index).await })
    }

    /// Removes the servers [`Self::ensure_managed_server`] added.
    fn remove_managed_servers<'a>(
        &'a self,
        _instance_id: &'a str,
    ) -> BoxFuture<'a, crate::Result<()>> {
        Box::pin(async { Ok(()) })
    }

    /// Drops the servers a modpack supplied.
    fn discard_modpack_servers<'a>(
        &'a self,
        _instance_id: &'a str,
    ) -> BoxFuture<'a, crate::Result<()>> {
        Box::pin(async { Ok(()) })
    }

    fn desync_server<'a>(
        &'a self,
        _instance_id: &'a str,
        _server_id: &'a str,
        _mode: DesyncServerMode,
    ) -> BoxFuture<'a, crate::Result<()>> {
        Box::pin(async {
            Err(crate::ErrorKind::InputError(
                "server syncing is not available".to_string(),
            )
            .into())
        })
    }
}

/// Each instance has only its own `servers.dat`.
pub(crate) struct LocalServerLists;

impl ServerLists for LocalServerLists {}
