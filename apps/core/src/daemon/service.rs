//! Core as an OS service running as `amberite-core`: a Windows Service, a systemd unit, or a launchd
//! daemon. The service runs the launcher (`core-cli run`, see `update::launcher`), which runs Core
//! and restarts it after an update. The OS starts the launcher at boot and again whenever it
//! exits. Stopping the service stops Core only; servers keep running.

use std::path::Path;

use color_eyre::eyre::Result;

#[cfg(windows)]
pub use platform::dispatch;

/// The service's name on every OS.
pub const NAME: &str = "amberite-core";

/// Register Core to run `exe` as `amberite-core`, and start it. Replaces an earlier registration.
/// Returns a line to print, or why the service could not be registered.
pub fn register(exe: &Path, core_password: Option<&str>) -> Result<String> {
    platform::register(exe, core_password)
}

/// Stop the service if it is registered and running, waiting until it has stopped.
pub fn stop() -> Result<()> {
    platform::stop()
}

/// Start the service again after `stop`. Fails when it is not registered.
pub fn start() -> Result<()> {
    platform::start()
}

/// Stop and remove the service. A service that is not registered is skipped.
pub fn unregister() -> Result<()> {
    platform::unregister()
}

/// Where the service is, as anyone on the machine can see it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    /// Not registered, or it cannot be told.
    NotRegistered,
    Stopped,
    Running,
}

/// The service's state now. Needs no admin rights. In a dev stack, the dev runner's: that
/// Core is always set up, and runs when the runner says so.
pub fn state() -> State {
    match super::dev::program() {
        Some(super::dev::Program::Is(
            super::dev::State::Running | super::dev::State::Starting,
        )) => State::Running,
        Some(_) => State::Stopped,
        None => platform::state(),
    }
}

#[cfg(windows)]
mod platform {
    use std::{
        ffi::OsString,
        path::Path,
        sync::Arc,
        time::{Duration, Instant},
    };

    use color_eyre::eyre::{Result, WrapErr, eyre};
    use tokio::sync::Notify;
    use windows_service::{
        define_windows_service,
        service::{
            ServiceAccess, ServiceAction, ServiceActionType, ServiceControl,
            ServiceControlAccept, ServiceErrorControl, ServiceExitCode,
            ServiceFailureActions, ServiceFailureResetPeriod, ServiceInfo,
            ServiceStartType, ServiceState, ServiceStatus, ServiceType,
        },
        service_control_handler::{self, ServiceControlHandlerResult},
        service_dispatcher,
        service_manager::{ServiceManager, ServiceManagerAccess},
    };
    use windows_sys::Win32::{
        Security::DACL_SECURITY_INFORMATION,
        System::Services::SetServiceObjectSecurity,
    };

    use super::{NAME, State};
    use crate::daemon::{
        account::CORE,
        win::{SecurityDescriptor, check},
    };

    /// The default service permissions, set explicitly so a registration from an older Core,
    /// which let `amberite-core` stop and start the service, loses that. The launcher restarts Core
    /// itself, so `amberite-core` needs no control over the service.
    const PERMISSIONS: &str = "D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)         (A;;CCLCSWLOCRRC;;;IU)(A;;CCLCSWLOCRRC;;;SU)";

    pub fn register(exe: &Path, core_password: Option<&str>) -> Result<String> {
        let manager = ServiceManager::local_computer(
            None::<&str>,
            ServiceManagerAccess::CONNECT
                | ServiceManagerAccess::CREATE_SERVICE,
        )?;
        let info = ServiceInfo {
            name: NAME.into(),
            display_name: "Amberite Core".into(),
            service_type: ServiceType::OWN_PROCESS,
            start_type: ServiceStartType::AutoStart,
            error_control: ServiceErrorControl::Normal,
            executable_path: exe.into(),
            launch_arguments: vec!["run".into(), "--service".into()],
            dependencies: vec![],
            account_name: Some(format!(r".\{CORE}").into()),
            account_password: core_password.map(Into::into),
        };
        let access = ServiceAccess::QUERY_STATUS
            | ServiceAccess::START
            | ServiceAccess::CHANGE_CONFIG
            | ServiceAccess::WRITE_DAC;
        let service = match manager.open_service(NAME, access) {
            Ok(service) => {
                service.change_config(&info)?;
                service
            }
            Err(_) => manager.create_service(&info, access)?,
        };
        service.set_description(
            "Runs and manages Minecraft servers for Amberite.",
        )?;
        let restart = ServiceAction {
            action_type: ServiceActionType::Restart,
            delay: Duration::from_secs(5),
        };
        service.update_failure_actions(ServiceFailureActions {
            reset_period: ServiceFailureResetPeriod::After(
                Duration::from_secs(24 * 60 * 60),
            ),
            reboot_msg: None,
            command: None,
            actions: Some(vec![restart.clone(), restart.clone(), restart]),
        })?;
        // Restart after any exit with an error, not only after a crash.
        service.set_failure_actions_on_non_crash_failures(true)?;
        let descriptor = SecurityDescriptor::from_sddl(PERMISSIONS)?;
        // SAFETY: a valid service handle and descriptor.
        check(unsafe {
            SetServiceObjectSecurity(
                service.raw_handle(),
                DACL_SECURITY_INFORMATION,
                descriptor.as_ptr(),
            )
        })
        .wrap_err("could not set the service's permissions")?;
        service
            .start::<&str>(&[])
            .wrap_err("the service did not start")?;
        Ok(format!("Windows service \"{NAME}\" registered and started"))
    }

    /// The service's permissions let interactive users query it.
    pub fn state() -> State {
        let status = ServiceManager::local_computer(
            None::<&str>,
            ServiceManagerAccess::CONNECT,
        )
        .and_then(|manager| {
            manager.open_service(NAME, ServiceAccess::QUERY_STATUS)
        })
        .and_then(|service| service.query_status());
        match status.map(|status| status.current_state) {
            Err(_) => State::NotRegistered,
            Ok(ServiceState::Stopped | ServiceState::StopPending) => {
                State::Stopped
            }
            Ok(_) => State::Running,
        }
    }

    pub fn stop() -> Result<()> {
        let manager = ServiceManager::local_computer(
            None::<&str>,
            ServiceManagerAccess::CONNECT,
        )?;
        let Ok(service) = manager.open_service(
            NAME,
            ServiceAccess::QUERY_STATUS | ServiceAccess::STOP,
        ) else {
            return Ok(());
        };
        if service.query_status()?.current_state != ServiceState::Stopped {
            let _ = service.stop();
        }
        let deadline = Instant::now() + Duration::from_secs(60);
        while service.query_status()?.current_state != ServiceState::Stopped {
            if Instant::now() > deadline {
                return Err(eyre!("the {NAME} service did not stop"));
            }
            std::thread::sleep(Duration::from_millis(250));
        }
        Ok(())
    }

    pub fn start() -> Result<()> {
        let manager = ServiceManager::local_computer(
            None::<&str>,
            ServiceManagerAccess::CONNECT,
        )?;
        manager
            .open_service(NAME, ServiceAccess::START)?
            .start::<&str>(&[])?;
        Ok(())
    }

    pub fn unregister() -> Result<()> {
        stop()?;
        let manager = ServiceManager::local_computer(
            None::<&str>,
            ServiceManagerAccess::CONNECT,
        )?;
        if let Ok(service) = manager.open_service(NAME, ServiceAccess::DELETE) {
            service.delete()?;
        }
        Ok(())
    }

    define_windows_service!(ffi_service_main, service_main);

    /// Run Core under the service manager. `core-cli run --service` lands here.
    pub fn dispatch() -> Result<()> {
        service_dispatcher::start(NAME, ffi_service_main)
            .wrap_err("core-cli run --service is only for the service manager")
    }

    fn service_main(_arguments: Vec<OsString>) {
        let paths =
            crate::daemon::paths::Paths::new(crate::daemon::config::data_dir());
        // A service has no console, so the file log starts before anything can fail.
        crate::daemon::logging(&paths, "launcher");
        let stop = Arc::new(Notify::new());
        let stop_requested = Arc::clone(&stop);
        let Ok(status) = service_control_handler::register(
            NAME,
            move |control| match control {
                ServiceControl::Stop | ServiceControl::Shutdown => {
                    stop_requested.notify_one();
                    ServiceControlHandlerResult::NoError
                }
                ServiceControl::Interrogate => {
                    ServiceControlHandlerResult::NoError
                }
                _ => ServiceControlHandlerResult::NotImplemented,
            },
        ) else {
            return;
        };
        let report = |state, accept, exit_code| {
            let _ = status.set_service_status(ServiceStatus {
                service_type: ServiceType::OWN_PROCESS,
                current_state: state,
                controls_accepted: accept,
                exit_code,
                checkpoint: 0,
                wait_hint: Duration::default(),
                process_id: None,
            });
        };
        report(
            ServiceState::Running,
            ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN,
            ServiceExitCode::Win32(0),
        );
        let result = tokio::runtime::Runtime::new()
            .map_err(Into::into)
            .and_then(|runtime| {
                runtime.block_on(crate::update::launcher::run(
                    &paths,
                    true,
                    async move { stop.notified().await },
                ))
            });
        // Any other exit makes the service manager start Core again.
        let exit_code = match result {
            Ok(0) => ServiceExitCode::Win32(0),
            Ok(code) => ServiceExitCode::ServiceSpecific(code as u32),
            Err(error) => {
                tracing::error!("{error:?}");
                ServiceExitCode::ServiceSpecific(1)
            }
        };
        report(
            ServiceState::Stopped,
            ServiceControlAccept::empty(),
            exit_code,
        );
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::path::Path;

    use color_eyre::eyre::Result;

    use super::{NAME, State};
    use crate::{daemon::account::CORE, util::write_whole};

    const UNIT: &str = "/etc/systemd/system/amberite-core.service";

    pub fn state() -> State {
        if !systemd() || !Path::new(UNIT).exists() {
            return State::NotRegistered;
        }
        let active = std::process::Command::new("systemctl")
            .args(["is-active", NAME])
            .output()
            .is_ok_and(|output| {
                matches!(
                    String::from_utf8_lossy(&output.stdout).trim(),
                    "active" | "activating" | "reloading"
                )
            });
        if active {
            State::Running
        } else {
            State::Stopped
        }
    }

    /// Whether systemd runs this machine. WSL without systemd and containers do not.
    fn systemd() -> bool {
        Path::new("/run/systemd/system").exists()
    }

    fn systemctl(args: &[&str]) -> Result<()> {
        let output = std::process::Command::new("systemctl")
            .args(args)
            .output()?;
        if !output.status.success() {
            color_eyre::eyre::bail!(
                "systemctl {} failed: {}",
                args.join(" "),
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        Ok(())
    }

    pub fn register(
        exe: &Path,
        _core_password: Option<&str>,
    ) -> Result<String> {
        // KillMode=process: stopping the service signals only the launcher, which closes Core's
        // stdin to stop it, and never touches the servers Core started.
        let unit = format!(
            "[Unit]\n\
             Description=Amberite Core, the Minecraft server manager\n\
             Wants=network-online.target\n\
             After=network-online.target\n\
             \n\
             [Service]\n\
             User={CORE}\n\
             Group={CORE}\n\
             ExecStart={} run\n\
             KillMode=process\n\
             Restart=always\n\
             RestartSec=5\n\
             UMask=0027\n\
             \n\
             [Install]\n\
             WantedBy=multi-user.target\n",
            exe.display()
        );
        write_whole(Path::new(UNIT), unit.as_bytes())?;
        if !systemd() {
            return Ok(format!(
                "systemd is not running here, so Core does not start at boot. Run it with: sudo -u {CORE} {} run",
                exe.display()
            ));
        }
        systemctl(&["daemon-reload"])?;
        systemctl(&["enable", NAME])?;
        systemctl(&["restart", NAME])?;
        Ok(format!("systemd unit {NAME}.service enabled and started"))
    }

    pub fn stop() -> Result<()> {
        if systemd() && Path::new(UNIT).exists() {
            systemctl(&["stop", NAME])?;
        }
        Ok(())
    }

    pub fn start() -> Result<()> {
        systemctl(&["start", NAME])
    }

    pub fn unregister() -> Result<()> {
        if systemd() && Path::new(UNIT).exists() {
            systemctl(&["disable", "--now", NAME])?;
        }
        crate::util::if_present(std::fs::remove_file(UNIT))?;
        if systemd() {
            systemctl(&["daemon-reload"])?;
        }
        Ok(())
    }
}

/// Written against `launchctl` and `launchd.plist(5)` as documented; not yet run on a Mac.
#[cfg(target_os = "macos")]
mod platform {
    use std::{path::Path, process::Command};

    use color_eyre::eyre::Result;

    use super::State;
    use crate::{daemon::account::CORE, util::write_whole};

    const LABEL: &str = "dev.amberite.core";
    const PLIST: &str = "/Library/LaunchDaemons/dev.amberite.core.plist";

    /// `launchctl print` fails for a daemon that is not loaded.
    pub fn state() -> State {
        if !Path::new(PLIST).exists() {
            return State::NotRegistered;
        }
        match Command::new("launchctl")
            .args(["print", &format!("system/{LABEL}")])
            .output()
        {
            Ok(output)
                if output.status.success()
                    && String::from_utf8_lossy(&output.stdout)
                        .lines()
                        .any(|line| line.trim() == "state = running") =>
            {
                State::Running
            }
            Ok(_) => State::Stopped,
            Err(_) => State::NotRegistered,
        }
    }

    pub fn register(
        exe: &Path,
        _core_password: Option<&str>,
    ) -> Result<String> {
        stop()?;
        // AbandonProcessGroup: launchd leaves the servers alone when Core exits. HOME: launchd sets
        // none, and the sandbox asks for it. This is the account's own.
        let plist = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>{LABEL}</string>
  <key>UserName</key><string>{CORE}</string>
  <key>ProgramArguments</key>
  <array><string>{}</string><string>run</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>HOME</key><string>/var/empty</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>Umask</key><integer>23</integer>
</dict>
</plist>
"#,
            exe.display()
        );
        write_whole(Path::new(PLIST), plist.as_bytes())?;
        start()?;
        Ok(format!("launchd daemon {LABEL} loaded"))
    }

    pub fn stop() -> Result<()> {
        // Fails when the daemon is not loaded, which is fine.
        let _ = Command::new("launchctl")
            .args(["bootout", &format!("system/{LABEL}")])
            .output()?;
        Ok(())
    }

    pub fn start() -> Result<()> {
        // A daemon launchd still has loaded is started again in place: bootstrapping it twice
        // fails.
        let target = format!("system/{LABEL}");
        let loaded = Command::new("launchctl")
            .args(["print", &target])
            .output()?
            .status
            .success();
        let args: &[&str] = if loaded {
            &["kickstart", "-k", &target]
        } else {
            &["bootstrap", "system", PLIST]
        };
        let output = Command::new("launchctl").args(args).output()?;
        if !output.status.success() {
            color_eyre::eyre::bail!(
                "launchctl {} failed: {}",
                args[0],
                String::from_utf8_lossy(&output.stderr).trim()
            );
        }
        Ok(())
    }

    pub fn unregister() -> Result<()> {
        stop()?;
        Ok(crate::util::if_present(std::fs::remove_file(PLIST))?)
    }
}
