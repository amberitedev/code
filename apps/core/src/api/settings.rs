//! The Core's settings. Owner only; choosing what Core installs next needs a fresh ticket.

use futures::{Stream, StreamExt};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, checked, die, streams, unary};
use crate::{
    CoreRpcs,
    core_rpcs::{
        GetServerSettings, GetServerSettingsError, SetServerSettings,
        SetServerSettingsError, WatchServerSettings, WatchServerSettingsError,
    },
    settings,
};

rsfx::import!({ ServerSettings } from "@amberite/contracts/settings");

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    let builder =
        unary!(builder, core, [get_server_settings, set_server_settings]);
    streams!(builder, core, [watch_server_settings])
}

impl Core {
    async fn get_server_settings(
        &self,
        _: GetServerSettings,
        call: RpcContext,
    ) -> Result<ServerSettings, Failure<GetServerSettingsError>> {
        self.owner(&call).await?;
        settings::get(self.engine.pool()).await.map_err(die)
    }

    async fn set_server_settings(
        &self,
        SetServerSettings { settings }: SetServerSettings,
        call: RpcContext,
    ) -> Result<(), Failure<SetServerSettingsError>> {
        let sql = self.engine.pool();
        let current = settings::get(sql).await.map_err(die)?;
        let dangerous = (settings.auto_update && !current.auto_update)
            || settings.update_channel != current.update_channel;
        if dangerous {
            self.dangerous(&call).await?;
        } else {
            self.owner(&call).await?;
        }
        settings::set(sql, &settings).await.map_err(die)
    }

    fn watch_server_settings(
        &self,
        _: WatchServerSettings,
        call: RpcContext,
    ) -> impl Stream<
        Item = Result<ServerSettings, Failure<WatchServerSettingsError>>,
    > + Send
    + use<> {
        let core = self.clone();
        let sql = self.engine.pool().clone();
        checked(async move { core.owner(&call).await }, move |_| {
            settings::watch(&sql).map(|item| item.map_err(die))
        })
    }
}
