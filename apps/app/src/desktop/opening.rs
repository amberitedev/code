//! Deep links and opened files, and `crate::local_api::endpoints::desktop::GetOpeningCommand`.

use axum::{Router, extract::State};
use contracts::{
    ApiError, Json,
    server::{Mount, Req},
};
use engine::emit_warning;
use tauri::{Manager, Runtime};

use super::AppSlot;
use crate::accounts::oauth_utils::auth_code_reply::{
    normalize_deep_link_command, parse_auth_deeplink, submit_deeplink,
};
use crate::local_api::endpoints::desktop::{
    AmberiteCommand, Command, GetOpeningCommand,
};

pub fn routes(app: AppSlot) -> Router {
    Router::new()
        .endpoint::<GetOpeningCommand, _, _>(opening_route)
        .with_state(app)
}

async fn opening_route(
    State(app): State<AppSlot>,
    _: Req<GetOpeningCommand>,
) -> Result<Json<Option<Command>>, ApiError> {
    get_opening_command(app.wait().await)
        .await
        .map(Json)
        .map_err(crate::local_api::api_error)
}

/// The Amberite command behind a deep link, or `None` for anything else.
fn amberite_command(command: &str) -> Option<AmberiteCommand> {
    let path = command.strip_prefix("amberite://")?.trim_end_matches('/');
    let code = path.strip_prefix("approve/")?;
    let valid = code.len() <= 9
        && code.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '-'
        });
    valid.then(|| AmberiteCommand::ApproveCore {
        code: code.to_uppercase(),
    })
}

async fn parse_opening_command(
    feeds: &engine::Feeds,
    command: &str,
) -> engine::Result<Command> {
    if let Some(command) = amberite_command(command) {
        return Ok(Command::Amberite(command));
    }
    Ok(Command::Modrinth(
        crate::desktop::deep_links::parse_command(feeds, command).await?,
    ))
}

// Get opening command
// For example, if a user clicks on an .mrpack to open the app.
// This should be called once and only when the app is done booting up and ready to receive a command
// Returns a Command struct
#[cfg(target_os = "macos")]
async fn get_opening_command(
    app: &tauri::AppHandle,
) -> engine::Result<Option<Command>> {
    if crate::dev::config().is_some() {
        return Ok(None);
    }
    let state = crate::macos::deep_link::get_or_init_payload(app);
    let feeds = app.state::<engine::Feeds>();
    let payload = state.payload.lock().await;
    let cmd_arg = std::env::args_os()
        .nth(1)
        .map(|path| path.to_string_lossy().to_string());

    return if let Some(payload) = payload.as_ref() {
        opening_command(&feeds, payload).await
    } else if let Some(cmd_arg) = cmd_arg {
        opening_command(&feeds, &cmd_arg).await
    } else {
        Ok(None)
    };
}

#[cfg(not(target_os = "macos"))]
async fn get_opening_command(
    app: &tauri::AppHandle,
) -> engine::Result<Option<Command>> {
    if crate::dev::config().is_some() {
        return Ok(None);
    }
    let feeds = app.state::<engine::Feeds>();
    // Tauri is not CLI, we use arguments as path to file to call
    let cmd_arg = std::env::args_os().nth(1);

    let cmd_arg = cmd_arg.map(|path| path.to_string_lossy().to_string());
    if let Some(cmd) = cmd_arg {
        return opening_command(&feeds, &cmd).await;
    }
    Ok(None)
}

/// A link or file the running App was asked to open. Only a sign-in link acts: nothing shows the
/// others yet, so they only bring the App forward.
pub async fn handle_command<R: Runtime>(
    app: tauri::AppHandle<R>,
    command: String,
) -> engine::Result<()> {
    let feeds = app.state::<engine::Feeds>();
    let command = normalize_deep_link_command(&command);
    if accept_auth_deeplink(&feeds, &command).await {
        return Ok(());
    }

    tracing::info!("handle command: {command}");
    if crate::dev::may_take_focus()
        && let Some(window) = app.get_window("main")
    {
        let _ = window.set_focus();
    }
    Ok(())
}

async fn opening_command(
    feeds: &engine::Feeds,
    command: &str,
) -> engine::Result<Option<Command>> {
    let command = normalize_deep_link_command(command);
    if accept_auth_deeplink(feeds, &command).await {
        return Ok(None);
    }

    tracing::info!("opening command {command}");
    Ok(Some(parse_opening_command(feeds, &command).await?))
}

async fn accept_auth_deeplink(feeds: &engine::Feeds, command: &str) -> bool {
    let Some((code, nonce)) = parse_auth_deeplink(command) else {
        return false;
    };

    tracing::info!("Handling Modrinth auth deep link");
    if !submit_deeplink(code, &nonce) {
        const MESSAGE: &str = "Couldn't finish signing in. Please try again.";
        if let Err(error) = emit_warning(feeds, MESSAGE).await {
            tracing::error!("{MESSAGE} ({error})");
        }
    }
    true
}
