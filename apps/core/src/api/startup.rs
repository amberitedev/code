//! How a server starts: the command it runs, and the Java: a managed major other than the one the
//! Minecraft version needs, or, as an advanced override, a custom Java path. Both run as
//! `copal-servers` like every server.

use contracts::{ApiError, ErrorCode};
use engine::state::InstanceLaunchOverridesPatch;
use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, CoreState, die, internal, invalid, not_found, unary};
use crate::{
    CoreRpcs,
    access::{Caller, activity},
    core_rpcs::{
        GetStartup, GetStartupError, SetJava, SetJavaError, SetStartup,
        SetStartupError,
    },
    servers::{launch, platform, server_rows},
};

rsfx::import!({ Action, Startup } from "@amberite/contracts/core");

/// Java majors Core installs.
const MAJORS: [u32; 5] = [8, 11, 17, 21, 25];

/// Choose the managed Java major, or `None` for the one the version needs.
async fn set_major(
    state: &CoreState,
    caller: &Caller,
    id: &str,
    major: Option<u32>,
) -> Result<(), ApiError> {
    if let Some(major) = major
        && !MAJORS.contains(&major)
    {
        return Err(ApiError::new(
            ErrorCode::InvalidInput,
            format!("Core installs Java {MAJORS:?}, not {major}."),
        ));
    }
    // The major the version needs is the default, not a choice: stored, it would pin the server
    // to it after a game version change.
    let platform = platform::platform(&state.engine, id)
        .await
        .map_err(super::api_error)?;
    let needed = match platform {
        Some(platform) => {
            engine::server::java_major(&state.engine, &platform.game_version)
                .await
                .ok()
        }
        None => None,
    };
    let chosen = major.filter(|major| Some(*major) != needed);
    server_rows::set_java_version(&state.db, id, chosen.map(i64::from))
        .await
        .map_err(internal)?;
    activity::log(&state.db, caller, Some(id), Action::SettingsChanged {})
        .await;
    Ok(())
}

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(builder, core, [get_startup, set_startup, set_java])
}

impl Core {
    async fn get_startup(
        &self,
        GetStartup { server_id: id }: GetStartup,
        call: RpcContext,
    ) -> Result<Startup, Failure<GetStartupError>> {
        self.on_server(&call, &id).await?;
        let row = server_rows::get(&self.db, &self.engine, &id)
            .await
            .map_err(die)?
            .ok_or_else(|| not_found(&id))?;
        let Some(platform) =
            platform::platform(&self.engine, &id).await.map_err(die)?
        else {
            return Ok(Startup {
                java_version: None,
                original_invocation: None,
            });
        };
        let java_version =
            launch::java_major(&self.engine, &row, &platform.game_version)
                .await
                .ok();
        let original_invocation =
            engine::server::server_command(&self.engine, &id)
                .await
                .ok()
                .map(|command| {
                    // Shown with the tuned flags, whatever the server's own.
                    let tuned = server_rows::ServerRow {
                        jvm_flags: None,
                        ..row.clone()
                    };
                    launch::invocation(&launch::args(
                        self.servers.paths(),
                        &tuned,
                        command.args,
                    ))
                });
        Ok(Startup {
            java_version,
            original_invocation,
        })
    }

    async fn set_startup(
        &self,
        SetStartup {
            server_id,
            java_version,
        }: SetStartup,
        call: RpcContext,
    ) -> Result<(), Failure<SetStartupError>> {
        let caller = self.on_server(&call, &server_id).await?;
        set_major(self, &caller, &server_id, java_version)
            .await
            .map_err(invalid)
    }

    async fn set_java(
        &self,
        SetJava {
            server_id: id,
            path,
        }: SetJava,
        call: RpcContext,
    ) -> Result<(), Failure<SetJavaError>> {
        let caller = self.on_server(&call, &id).await?;
        if let Some(path) = &path {
            let path = std::path::Path::new(path);
            if !path.is_absolute() || !path.is_file() {
                return Err(invalid(ApiError::new(
                    ErrorCode::InvalidInput,
                    "A custom Java is an absolute path to its java binary on the Core's machine.",
                )));
            }
        }
        super::performance::edit_launch(
            self,
            &id,
            InstanceLaunchOverridesPatch {
                java_path: Some(path),
                ..Default::default()
            },
        )
        .await
        .map_err(invalid)?;
        activity::log(&self.db, &caller, Some(&id), Action::SettingsChanged {})
            .await;
        Ok(())
    }
}
