//! Who may join a server: its whitelist and its bans.

use futures::{Stream, StreamExt as _};
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, busy, checked, die, fail, streams, unary};
use crate::{
    CoreRpcs,
    access::activity,
    core_rpcs::{
        AllowPlayer, AllowPlayerError, BanPlayer, BanPlayerError,
        DisallowPlayer, DisallowPlayerError, SetOperator, SetOperatorError,
        SetWhitelist, SetWhitelistError, UnbanPlayer, UnbanPlayerError,
        WatchPlayerLists, WatchPlayerListsError,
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
    let builder = streams!(builder, core, [watch_player_lists]);
    unary!(
        builder,
        core,
        [
            set_whitelist,
            allow_player,
            disallow_player,
            set_operator,
            ban_player,
            unban_player
        ]
    )
}

impl Core {
    /// The player a list has by `player`. Without it, whoever joins the server as `name`: the
    /// Minecraft account, or on a server that does not check who players are, anyone who calls
    /// themselves that.
    async fn named<E>(
        &self,
        id: &str,
        name: &str,
        player: Option<String>,
    ) -> Result<Account, Failure<E>>
    where
        E: From<PlayerNotFound> + From<NameLookupFailed>,
    {
        let name = name.trim();
        // Not looked up: someone else may have the name by now.
        if let Some(player) =
            player.and_then(|id| uuid::Uuid::parse_str(&id).ok())
        {
            return Ok(Account {
                id: player.to_string(),
                name: name.to_owned(),
            });
        }
        let files = self.servers.player_files(id).await.map_err(die)?;
        let account = if files.offline() {
            players::unchecked(&files, name)
        } else {
            players::look_up(name)
                .await
                .map_err(|_| fail(NameLookupFailed {}))?
        };
        account.ok_or_else(|| {
            fail(PlayerNotFound {
                player: name.into(),
            })
        })
    }

    fn watch_player_lists(
        &self,
        WatchPlayerLists { server_id }: WatchPlayerLists,
        call: RpcContext,
    ) -> impl Stream<Item = Result<PlayerLists, Failure<WatchPlayerListsError>>>
    + Send
    + use<> {
        let core = self.clone();
        let id = server_id.clone();
        checked(
            {
                let core = self.clone();
                async move { core.on_server(&call, &server_id).await }
            },
            move |_| {
                let sql = core.engine.pool().clone();
                let follow = {
                    let (core, id) = (core.clone(), id.clone());
                    async move { core.servers.follow_player_files(&id).await }
                };
                sql.reactive([players::key(&id)], move || {
                    let (core, id) = (core.clone(), id.clone());
                    async move { core.servers.player_lists(&id).await }
                })
                .map(|read| read.map_err(die))
                .take_until(follow)
            },
        )
    }

    async fn set_whitelist(
        &self,
        SetWhitelist { server_id: id, on }: SetWhitelist,
        call: RpcContext,
    ) -> Result<(), Failure<SetWhitelistError>> {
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
        Ok(())
    }

    async fn allow_player(
        &self,
        AllowPlayer {
            server_id: id,
            name,
            id: player,
        }: AllowPlayer,
        call: RpcContext,
    ) -> Result<(), Failure<AllowPlayerError>> {
        let caller = self.on_server(&call, &id).await?;
        let account = self.named(&id, &name, player).await?;
        self.servers
            .allow(&id, &account)
            .await
            .map_err(|error| busy(&id, error))?;
        // Their other accounts may join again too.
        self.access.players.notify_one();
        let action = Action::PlayerAllowed { name: account.name };
        activity::log(&self.db, &caller, Some(&id), action).await;
        Ok(())
    }

    async fn disallow_player(
        &self,
        DisallowPlayer {
            server_id: id,
            id: player,
        }: DisallowPlayer,
        call: RpcContext,
    ) -> Result<(), Failure<DisallowPlayerError>> {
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
        Ok(())
    }

    async fn set_operator(
        &self,
        SetOperator {
            server_id: id,
            id: player,
            on,
        }: SetOperator,
        call: RpcContext,
    ) -> Result<(), Failure<SetOperatorError>> {
        let caller = self.on_server(&call, &id).await?;
        let name = self
            .servers
            .set_operator(&id, &player, on)
            .await
            .map_err(|error| busy(&id, error))?;
        if let Some(name) = name {
            let action = if on {
                Action::OperatorAdded { name }
            } else {
                Action::OperatorRemoved { name }
            };
            activity::log(&self.db, &caller, Some(&id), action).await;
        }
        Ok(())
    }

    async fn ban_player(
        &self,
        BanPlayer {
            server_id: id,
            name,
            id: player,
            reason,
        }: BanPlayer,
        call: RpcContext,
    ) -> Result<(), Failure<BanPlayerError>> {
        let caller = self.on_server(&call, &id).await?;
        let account = self.named(&id, &name, player).await?;
        self.servers
            .ban(&id, &account, reason.as_deref())
            .await
            .map_err(|error| busy(&id, error))?;
        let action = Action::PlayerBanned { name: account.name };
        activity::log(&self.db, &caller, Some(&id), action).await;
        Ok(())
    }

    async fn unban_player(
        &self,
        UnbanPlayer {
            server_id: id,
            id: player,
        }: UnbanPlayer,
        call: RpcContext,
    ) -> Result<(), Failure<UnbanPlayerError>> {
        let caller = self.on_server(&call, &id).await?;
        let name = self
            .servers
            .unban(&id, &player)
            .await
            .map_err(|error| busy(&id, error))?;
        if let Some(name) = name {
            let action = Action::PlayerUnbanned { name };
            activity::log(&self.db, &caller, Some(&id), action).await;
            // Sharing the server with them kept them off it while they were banned.
            self.access.players.notify_one();
        }
        Ok(())
    }
}
