#![cfg_attr(
    test,
    allow(
        clippy::disallowed_methods,
        reason = "no crash cuts off a test's files"
    )
)]
#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]
#![recursion_limit = "256"]

use crate::state::Desktop;
use native_dialog::{DialogBuilder, MessageLevel};
use std::sync::Arc;
use tauri::{Listener, Manager};

rsfx::import!({ DesktopRpcs } from "@amberite/contracts/desktop");

mod accounts;
mod cores;
mod data_dir;
mod db;
mod db_backup;
mod desktop;
mod dev;
mod discord;
mod engine_handle;
mod engine_rpc;
mod hooks;
mod key_value_store;
mod launch;
mod library;
mod live;
mod logger;
mod onboarding;
mod presence;
mod reactions;
mod screenshots;
mod settings;
mod skins;
mod state;

#[cfg(target_os = "macos")]
mod macos;

/// Every request the App makes names it with this, the engine's to Modrinth too.
fn user_agent() -> String {
    format!(
        "amberite/{} ({})",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS
    )
}

const CRASH_REPORTS_DSN: &str = "https://41be2737bd5d1543b964c7da351c2053@o4511631054733312.ingest.de.sentry.io/4512543945261136";

/// Starts the engine and signs a dev App in before its routes open. Setup runs it, and
/// `RetryStartup` runs it again after a failure.
async fn start_engine(
    app: tauri::AppHandle,
    feeds: engine::Feeds,
    presence: Arc<presence::Presence>,
) -> anyhow::Result<Desktop> {
    tracing::info!("Initializing app state...");
    // Before the engine opens, so the files its startup changes are caught up with too.
    let paths = feeds.paths().subscribe();
    let started = async {
        let state = data_dir::open(
            data_dir::resolve(&app.config().identifier)?,
            feeds,
            dev::accounts()?,
            // The plugin's stores, behind the page's `TauriPersistence`.
            app.state::<rsfx::persistence::BackingPersistence>()
                .inner()
                .clone(),
        )
        .await?;
        engine::crash_reports::set_enabled(
            settings::client(state.pool())
                .await
                .is_ok_and(|settings| settings.telemetry),
        );
        engine::crash_reports::start(
            CRASH_REPORTS_DSN,
            concat!("amberite-app@", env!("CARGO_PKG_VERSION")),
        );
        accounts::self_hosted::bind_origin(state.accounts(), &state.sessions)
            .await?;
        reactions::start(&state, Arc::clone(&presence), app.clone(), paths);
        #[cfg(debug_assertions)]
        dev::sign_in(&state, &presence).await;
        let renamed = state.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = accounts::amberite::update_names(&renamed).await
            {
                tracing::warn!(
                    "Could not update Minecraft names on Amberite: {error}"
                );
            }
        });
        let prewarming = state.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) =
                skins::minecraft_skins::prewarm_skin_previews(&prewarming).await
            {
                tracing::warn!("Failed to prewarm skin previews: {error}");
            }
        });
        anyhow::Ok(state)
    }
    .await;
    if let Err(error) = &started {
        tracing::error!("The engine could not start: {error:#}");
    }
    started
}

/// Shows the main window once its page has loaded, so it never shows blank. A dev App hidden by
/// the runner stays hidden, and one that may not take focus shows behind the window in use.
fn show_window(win: &tauri::Window) {
    if dev::window_hidden() {
        return;
    }
    #[cfg(target_os = "windows")]
    if !dev::may_take_focus() && !win.is_visible().unwrap_or(true) {
        place_behind_foreground(win);
    }
    if let Err(e) = win.show() {
        DialogBuilder::message()
            .set_level(MessageLevel::Error)
            .set_title("Initialization error")
            .set_text(format!(
                "Cannot display application window due to an error:\n{e}"
            ))
            .alert()
            .show()
            .unwrap();
        panic!("cannot display application window")
    } else if dev::may_take_focus() {
        let _ = win.set_focus();
    }
}

/// Puts a hidden window behind the window in use, so showing it covers nothing.
#[cfg(target_os = "windows")]
fn place_behind_foreground(win: &tauri::Window) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetForegroundWindow, GetWindowLongW, HWND_BOTTOM,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos, WS_EX_TOPMOST,
    };

    let Ok(hwnd) = win.hwnd() else { return };
    let foreground = unsafe { GetForegroundWindow() };
    // Going behind a topmost window would make this one topmost too.
    let topmost = unsafe { GetWindowLongW(foreground, GWL_EXSTYLE) } as u32
        & WS_EX_TOPMOST.0
        != 0;
    let behind = if foreground.is_invalid() || topmost {
        HWND_BOTTOM
    } else {
        foreground
    };
    let flags = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE;
    // The foreground window can close in between; the bottom always works.
    if unsafe { SetWindowPos(hwnd, Some(behind), 0, 0, 0, 0, flags) }.is_err() {
        let _ =
            unsafe { SetWindowPos(hwnd, Some(HWND_BOTTOM), 0, 0, 0, 0, flags) };
    }
}

// if Tauri app is called with arguments, then those arguments will be treated as commands
// ie: deep links or filepaths for .mrpacks
fn main() {
    match copal_sandbox::helper::run_default() {
        Ok(true) => return,
        Ok(false) => {}
        Err(error) => {
            eprintln!("Error running sandbox helper: {error:?}");
            std::process::exit(1);
        }
    }

    dev::prepare();
    engine::install_crypto_provider();

    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("failed to create app async runtime");
    tauri::async_runtime::set(runtime.handle().clone());

    /*
        tracing is set based on the environment variable RUST_LOG=xxx, depending on the amount of logs to show
            ERROR > WARN > INFO > DEBUG > TRACE
        eg. RUST_LOG=info will show info, warn, and error logs
            RUST_LOG="engine=trace" will show *all* messages but from engine only (and not dependencies using similar crates)
            RUST_LOG="engine=trace" will show *all* messages but from engine only (and not dependencies using similar crates)

        Error messages returned to Tauri will display as traced error logs if they return an error.
        This will also include an attached span trace if the error is from a tracing error, and the level is set to info, debug, or trace

        on unix:
            RUST_LOG="engine=trace" {run command}

    */

    let mut tauri_context = tauri::generate_context!();
    if let Some(dev_url) =
        dev::config().and_then(|config| config.dev_url.clone())
    {
        tauri_context.config_mut().build.dev_url = Some(dev_url);
    }
    if !dev::may_take_focus() {
        // A WebView takes keyboard focus as it is created, even in a window that is never shown.
        // On Windows, an unfocused window also shows without activating.
        for window in &mut tauri_context.config_mut().app.windows {
            window.focus = false;
        }
    }

    let _log_guard =
        match data_dir::logs_dir(&tauri_context.config().identifier) {
            Ok(logs_dir) => logger::start_logger(&logs_dir),
            Err(error) => {
                eprintln!("Could not start logger: {error:#}");
                None
            }
        };

    tracing::info!("Initialized tracing subscriber. Loading Modrinth App!");

    let cores = Arc::new(cores::Cores::new());
    let feeds = engine::Feeds::new();
    let engine = engine_handle::EngineHandle::default();
    let presence = Arc::new(
        presence::Presence::init()
            .expect("failed to set up Discord and the main socket"),
    );
    let desktop = desktop::AppSlot::default();
    let updater = Arc::new(desktop::updater::Updater::new(desktop.clone()));
    let open_requests = desktop::opening::OpenRequests::default();

    let on_focus = Arc::clone(&presence);
    let mut builder = tauri::Builder::default().plugin(engine_rpc::plugin(
        engine_rpc::EngineRpc::new(engine.clone()),
        cores,
        Arc::clone(&presence),
        accounts::rpc::AccountsHost {
            engine: engine.clone(),
            presence: Arc::clone(&presence),
            app: desktop.clone(),
        },
        desktop::rpc::Host {
            engine: engine.clone(),
            updater: Arc::clone(&updater),
            open_requests: open_requests.clone(),
            identifier: tauri_context.config().identifier.as_str().into(),
            version: tauri_context.package_info().version.to_string(),
        },
    ));

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .menu(macos::menu::create)
            .on_menu_event(macos::menu::handle_event);
    }

    #[cfg(feature = "updater")]
    {
        use reqwest::header::{HeaderValue, USER_AGENT};
        builder = builder.plugin(
            tauri_plugin_updater::Builder::new()
                .header(
                    USER_AGENT,
                    HeaderValue::from_str(&user_agent()).unwrap(),
                )
                .unwrap()
                .build(),
        );
    }

    if dev::config().is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(
            |app, args, _cwd| {
                if let Some(payload) = args.get(1) {
                    tracing::info!("Handling command-line deep link");
                    desktop::opening::handle_command(app, payload);
                }

                if let Some(win) = app.get_window("main") {
                    let _ = win.set_focus();
                }
            },
        ));
    }

    builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_deep_link::init())
        // Links open through rsfx's `Opener`, which the page calls on a link's click.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        );

    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::WindowsAndMessaging::{
            SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
            SWP_NOZORDER, SetWindowPos,
        };

        // Refresh the hidden window's frame before window-state measures its client area.
        builder = builder.plugin(
            tauri::plugin::Builder::<_, ()>::new("window-frame")
                .on_window_ready(|window| {
                    if window.label() != "main" {
                        return;
                    }

                    let hwnd = match window.hwnd() {
                        Ok(hwnd) => hwnd,
                        Err(e) => {
                            tracing::warn!("Failed to get window handle: {e}");
                            return;
                        }
                    };

                    if let Err(e) = unsafe {
                        SetWindowPos(
                            hwnd,
                            None,
                            0,
                            0,
                            0,
                            0,
                            SWP_FRAMECHANGED
                                | SWP_NOACTIVATE
                                | SWP_NOMOVE
                                | SWP_NOSIZE
                                | SWP_NOZORDER,
                        )
                    } {
                        tracing::warn!("Failed to refresh window frame: {e}");
                    }
                })
                .build(),
        );
    }

    let mut window_state_flags = tauri_plugin_window_state::StateFlags::POSITION
        | tauri_plugin_window_state::StateFlags::SIZE;
    // Restoring a maximized window activates it.
    if dev::may_take_focus() {
        window_state_flags |= tauri_plugin_window_state::StateFlags::MAXIMIZED;
    }
    #[cfg(target_os = "windows")]
    let window_state_flags =
        window_state_flags | tauri_plugin_window_state::StateFlags::DECORATIONS;

    // A hidden App's window is never seen, so its size and position are not worth saving.
    let untracked_windows: &[&str] = if dev::window_hidden() {
        &["signin", "main"]
    } else {
        &["signin"]
    };

    builder = builder
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filename("app-window-state.json")
                .with_denylist(untracked_windows)
                // Restoring VISIBLE would override the hidden startup window.
                .with_state_flags(window_state_flags)
                .build(),
        )
        .setup(move |app| {
            let _ = desktop.set(app.handle().clone());
            app.manage(feeds.clone());
            let handle = app.handle().clone();
            app.state::<engine_handle::EngineHandle>().start(move || {
                start_engine(
                    handle.clone(),
                    feeds.clone(),
                    Arc::clone(&presence),
                )
            });

            desktop::opening::handle_launch(app.handle());
            let handle = app.handle().clone();
            app.listen("deep-link://new-url", move |url| {
                let payload = url.payload();
                // The plugin sends a list of links; an older one sent the link alone.
                let link = serde_json::from_str::<Vec<String>>(payload)
                    .ok()
                    .and_then(|links| links.into_iter().next())
                    .unwrap_or_else(|| payload.to_owned());
                tracing::info!("Handling deep link");
                desktop::opening::handle_command(&handle, &link);
            });

            #[cfg(not(target_os = "linux"))]
            if let Some(window) = app.get_window("main")
                && let Err(e) = window.set_shadow(true)
            {
                tracing::warn!("Failed to set window shadow: {e}");
            }

            if let Some(title) = dev::config().map(|config| &config.title)
                && let Some(window) = app.get_window("main")
                && let Err(e) = window.set_title(title)
            {
                tracing::warn!("Failed to set dev window title: {e}");
            }

            Ok(())
        });

    builder = builder
        .manage(open_requests)
        .manage(updater)
        .manage(engine)
        .on_page_load(|webview, payload| {
            if webview.label() == "main"
                && payload.event() == tauri::webview::PageLoadEvent::Finished
            {
                show_window(&webview.window());
            }
        });

    tracing::info!("Initializing app...");
    let app = builder.build(tauri_context);

    match app {
        Ok(app) => {
            let mut closes_games = false;
            app.run(move |app, event| {
                if let tauri::RunEvent::WindowEvent {
                    event: tauri::WindowEvent::Focused(true),
                    ..
                } = &event
                {
                    let presence = Arc::clone(&on_focus);
                    tauri::async_runtime::spawn(async move {
                        presence.main_socket.refresh().await;
                    });
                }
                // A game in a Flatpak ends with the App, or the next one cannot find it. The window stays
                // until they have closed, as only a person ends one that hangs.
                if let tauri::RunEvent::WindowEvent {
                    label,
                    event: tauri::WindowEvent::CloseRequested { api, .. },
                    ..
                } = &event
                    && label == "main"
                    && std::env::var_os("FLATPAK_ID").is_some()
                    && let Some(state) =
                        app.state::<engine_handle::EngineHandle>().try_get()
                    && !state.process_manager.get_all().is_empty()
                {
                    api.prevent_close();
                    if !std::mem::replace(&mut closes_games, true) {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            state.process_manager.close_all().await;
                            app.exit(0);
                        });
                    }
                }

                if matches!(&event, tauri::RunEvent::ExitRequested { .. })
                    && let Some(state) =
                        app.state::<engine_handle::EngineHandle>().try_get()
                    && let Err(error) = tauri::async_runtime::block_on(
                        skins::minecraft_skins::flush_pending_skin_change(
                            &state,
                        ),
                    )
                {
                    tracing::warn!(
                        "Failed to flush pending Minecraft skin change before exit: {error}"
                    );
                }

                // Without the window, such as when the system ends the App.
                if matches!(&event, tauri::RunEvent::ExitRequested { .. })
                    && std::env::var_os("FLATPAK_ID").is_some()
                    && let Some(state) =
                        app.state::<engine_handle::EngineHandle>().try_get()
                {
                    tauri::async_runtime::block_on(
                        state.process_manager.close_all(),
                    );
                }

                #[cfg(feature = "updater")]
                if matches!(&event, tauri::RunEvent::Exit) {
                    let updater =
                        app.state::<Arc<desktop::updater::Updater>>();
                    let should_restart = updater.restarts_after();
                    if let Some((update, data)) = &updater.take_downloaded() {
                        let state = app.state::<engine_handle::EngineHandle>().try_get();
                        fn set_changelog_toast(state: Option<&Desktop>, version: Option<String>) {
                            let Some(state) = state else {
                                return;
                            };
                            let toast_result: engine::Result<()> = tauri::async_runtime::block_on(async move {
                                let mut settings = crate::settings::client(state.pool()).await?;
                                settings.pending_update_toast_for_version = version;
                                crate::settings::set_client(state, settings).await
                            });
                            if let Err(e) = toast_result {
                                tracing::warn!(
                                    "Failed to set pending_update_toast: {e}"
                                )
                            }
                        }

						let current_version = &app.package_info().version;
						let mut version_parts = update.version.split('.');
						let major = version_parts.next().and_then(|part| part.parse::<u64>().ok());
						let minor = version_parts.next().and_then(|part| part.parse::<u64>().ok());
						let is_major_update = major.zip(minor).is_some_and(|version| {
							version > (current_version.major, current_version.minor)
						});
						set_changelog_toast(state.as_deref(), is_major_update.then(|| update.version.clone()));
                        let update = if should_restart {
                            (**update).clone()
                        } else {
                            (**update).clone().restart_after_install(false)
                        };
                        match update.install(data) {
                            Ok(()) => {
                                if should_restart {
                                    tracing::info!(
                                        "Pending update installed successfully (version {}); restarting because user requested reload",
                                        update.version
                                    );
                                    app.restart();
                                } else {
                                    tracing::info!(
                                        "Pending update installed successfully (version {}); exiting without relaunch (user did not request reload)",
                                        update.version
                                    );
                                }
                            }
                            Err(e) => {
                                tracing::error!(
                                    "Pending update install failed (version {}): {e}",
                                    update.version
                                );
                                set_changelog_toast(state.as_deref(), None);

                                DialogBuilder::message()
                                    .set_level(MessageLevel::Error)
                                    .set_title("Update error")
                                    .set_text(format!("Failed to install update due to an error:\n{e}"))
                                    .alert()
                                    .show()
                                    .unwrap();
                            }
                        }
                    }
                }
                #[cfg(target_os = "macos")]
                if let tauri::RunEvent::Opened { urls } = event {
                    tracing::info!("Handling webview open {urls:?}");

                    let file = urls
                        .into_iter()
                        .find_map(|url| url.to_file_path().ok());

                    if let Some(file) = file {
                        desktop::opening::handle_command(
                            app,
                            &file.to_string_lossy(),
                        );
                    }
                }
            });
        }
        Err(e) => {
            tracing::error!("Error while running tauri application: {:?}", e);

            #[cfg(target_os = "windows")]
            {
                // tauri doesn't expose runtime errors, so matching a string representation seems like the only solution
                if format!("{e:?}").contains(
                    "Runtime(CreateWebview(WebView2Error(WindowsError",
                ) {
                    DialogBuilder::message()
                        .set_level(MessageLevel::Error)
                        .set_title("Initialization error")
                        .set_text("Your Microsoft Edge WebView2 installation is corrupt.\n\nMicrosoft Edge WebView2 is required to run Modrinth App.\n\nLearn how to repair it at https://support.modrinth.com/en/articles/8797765-corrupted-microsoft-edge-webview2-installation")
                        .alert()
                        .show()
                        .unwrap();

                    panic!("webview2 initialization failed")
                }
            }

            DialogBuilder::message()
                .set_level(MessageLevel::Error)
                .set_title("Initialization error")
                .set_text(format!(
                    "Cannot initialize application due to an error:\n{e:?}"
                ))
                .alert()
                .show()
                .unwrap();

            panic!("{1}: {:?}", e, "error while running tauri application")
        }
    }
}

#[cfg(test)]
mod tests {
    /// Builds a TLS config the way crates relying on rustls's process-level
    /// provider do (e.g. async-tungstenite for the main socket), with the
    /// app's full dependency graph. This only fails here, not in app-lib's
    /// own tests, because a conflicting provider feature can come from
    /// unifying app-lib's dependencies with the Tauri plugins'.
    #[test]
    fn rustls_process_provider_is_resolvable() {
        let _ = rustls::ClientConfig::builder();
    }
}
