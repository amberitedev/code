//! Who may join a server: its whitelist and its bans.

use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, busy, die, fail, unary};
use crate::{
    CoreRpcs,
    access::activity,
    core_rpcs::{
        AllowPlayer, AllowPlayerError, BanPlayer, BanPlayerError,
        DisallowPlayer, DisallowPlayerError, GetPlayerLists,
        GetPlayerListsError, SetWhitelist, SetWhitelistError, UnbanPlayer,
        UnbanPlayerError,
    },
    servers::players::{self, Account},
};

rsfx::import!({
    Action, NameLookupFailed, PlayerLists, PlayerNotFound
} from "@amberite/contracts/core");

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(
        builder,
        core,
        [
            get_player_lists,
            set_whitelist,
            allow_player,
            disallow_player,
            ban_player,
            unban_player
        ]
    )
}

/// The Minecraft account called `name`.
async fn named<E>(name: &str) -> Result<Account, Failure<E>>
where
    E: From<PlayerNotFound> + From<NameLookupFailed>,
{
    let name = name.trim();
    players::look_up(name)
        .await
        .map_err(|_| fail(NameLookupFailed {}))?
        .ok_or_else(|| {
            fail(PlayerNotFound {
                player: name.into(),
            })
        })
}

impl Core {
    async fn get_player_lists(
        &self,
        GetPlayerLists { server_id: id }: GetPlayerLists,
        call: RpcContext,
    ) -> Result<PlayerLists, Failure<GetPlayerListsError>> {
        self.on_server(&call, &id).await?;
        self.servers.player_lists(&id).await.map_err(die)
    }

    async fn set_whitelist(
        &self,
        SetWhitelist { server_id: id, on }: SetWhitelist,
        call: RpcContext,
    ) -> Result<PlayerLists, Failure<SetWhitelistError>> {
        let caller = self.on_server(&call, &id).await?;
        self.servers
            .set_whitelist(&id, on)
            .await
            .map_err(|error| busy(&id, error))?;
        let action = if on {
            Action::WhitelistTurnedOn {}
        } else {
            Action::WhitelistTurnedOff {}
        };
        activity::log(&self.db, &caller, Some(&id), action).await;
        self.servers.player_lists(&id).await.map_err(die)
    }

    async fn allow_player(
        &self,
        AllowPlayer {
            server_id: id,
            name,
        }: AllowPlayer,
        call: RpcContext,
    ) -> Result<PlayerLists, Failure<AllowPlayerError>> {
        let caller = self.on_server(&call, &id).await?;
        let account = named(&name).await?;
        self.servers
            .allow(&id, &account)
            .await
            .map_err(|error| busy(&id, error))?;
        let action = Action::PlayerAllowed { name: account.name };
        activity::log(&self.db, &caller, Some(&id), action).await;
        self.servers.player_lists(&id).await.map_err(die)
    }

    async fn disallow_player(
        &self,
        DisallowPlayer {
            server_id: id,
            id: player,
        }: DisallowPlayer,
        call: RpcContext,
    ) -> Result<PlayerLists, Failure<DisallowPlayerError>> {
        let caller = self.on_server(&call, &id).await?;
        let name = self
            .servers
            .disallow(&id, &player)
            .await
            .map_err(|error| busy(&id, error))?;
        if let Some(name) = name {
            let action = Action::PlayerDisallowed { name };
            activity::log(&self.db, &caller, Some(&id), action).await;
        }
        self.servers.player_lists(&id).await.map_err(die)
    }

    async fn ban_player(
        &self,
        BanPlayer {
            server_id: id,
            name,
            reason,
        }: BanPlayer,
        call: RpcContext,
    ) -> Result<PlayerLists, Failure<BanPlayerError>> {
        let caller = self.on_server(&call, &id).await?;
        let account = named(&name).await?;
        self.servers
            .ban(&id, &account, reason.as_deref())
            .await
            .map_err(|error| busy(&id, error))?;
        let action = Action::PlayerBanned { name: account.name };
        activity::log(&self.db, &caller, Some(&id), action).await;
        self.servers.player_lists(&id).await.map_err(die)
    }

    async fn unban_player(
        &self,
        UnbanPlayer {
            server_id: id,
            id: player,
        }: UnbanPlayer,
        call: RpcContext,
    ) -> Result<PlayerLists, Failure<UnbanPlayerError>> {
        let caller = self.on_server(&call, &id).await?;
        let name = self
            .servers
            .unban(&id, &player)
            .await
            .map_err(|error| busy(&id, error))?;
        if let Some(name) = name {
            let action = Action::PlayerUnbanned { name };
            activity::log(&self.db, &caller, Some(&id), action).await;
        }
        self.servers.player_lists(&id).await.map_err(die)
    }
}
