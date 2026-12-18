//! Updating Core. Owner only; installing or rolling back needs a fresh ticket.

use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, die, fail, unary};
use crate::{
    CoreRpcs,
    access::{Caller, activity},
    core_rpcs::{
        CheckForUpdate, CheckForUpdateError, GetUpdate, GetUpdateError,
        InstallUpdate, InstallUpdateError, RollBack, RollBackError,
    },
    update::UpdateError,
};

rsfx::import!({
    Action, Restarting, UpdateFailed, UpdateStatus, UpdateUnavailable
} from "@amberite/contracts/core");

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(
        builder,
        core,
        [get_update, check_for_update, install_update, roll_back]
    )
}

impl Core {
    async fn get_update(
        &self,
        _: GetUpdate,
        call: RpcContext,
    ) -> Result<UpdateStatus, Failure<GetUpdateError>> {
        self.owner(&call).await?;
        self.update.status().await.map_err(die)
    }

    async fn check_for_update(
        &self,
        _: CheckForUpdate,
        call: RpcContext,
    ) -> Result<UpdateStatus, Failure<CheckForUpdateError>> {
        self.owner(&call).await?;
        self.update.check().await.map_err(|error| match error {
            UpdateError::NoRelease(_) => unavailable(error),
            error => fail(UpdateFailed {
                detail: error.to_string(),
            }),
        })
    }

    /// Answers once the update is installed, just before the Core restarts into it.
    async fn install_update(
        &self,
        InstallUpdate {
            allow_downgrade,
            retry,
        }: InstallUpdate,
        call: RpcContext,
    ) -> Result<Restarting, Failure<InstallUpdateError>> {
        let caller = self.dangerous(&call).await?;
        let (allow_downgrade, retry) =
            (allow_downgrade.unwrap_or(false), retry.unwrap_or(false));
        if allow_downgrade && caller != Caller::Local {
            return Err(unavailable(UpdateError::DowngradeRemote));
        }
        let version = self
            .update
            .apply(allow_downgrade, retry)
            .await
            .map_err(|error| match error {
                error if refusal(&error) => unavailable(error),
                error => fail(UpdateFailed {
                    detail: error.to_string(),
                }),
            })?
            .to_string();
        activity::log(
            &self.db,
            &caller,
            None,
            Action::CoreUpdated {
                version: version.clone(),
            },
        )
        .await;
        Ok(Restarting { version })
    }

    async fn roll_back(
        &self,
        _: RollBack,
        call: RpcContext,
    ) -> Result<Restarting, Failure<RollBackError>> {
        let caller = self.dangerous(&call).await?;
        let version = self.update.roll_back().await.map_err(|error| {
            if refusal(&error) {
                unavailable(error)
            } else {
                die(error)
            }
        })?;
        activity::log(
            &self.db,
            &caller,
            None,
            Action::CoreRolledBack {
                version: version.clone(),
            },
        )
        .await;
        Ok(Restarting { version })
    }
}

/// The update was refused before anything was downloaded, so nothing changed.
fn refusal(error: &UpdateError) -> bool {
    matches!(
        error,
        UpdateError::Downgrade(..)
            | UpdateError::DowngradeRemote
            | UpdateError::UpToDate(_)
            | UpdateError::FailedBefore(..)
            | UpdateError::NoRelease(_)
            | UpdateError::OnTrial
            | UpdateError::NothingToRollBackTo
    )
}

fn unavailable<E: From<UpdateUnavailable>>(error: UpdateError) -> Failure<E> {
    fail(UpdateUnavailable {
        detail: error.to_string(),
    })
}
