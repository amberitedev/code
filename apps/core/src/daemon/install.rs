//! `core-cli setup` and `core-cli uninstall`, each run once as admin. Setup creates the two
//! accounts, the data folder with its permissions, the rights to start Java as `amberite-servers`,
//! the firewall rules, and the service. Nothing runs as admin after that but
//! `core-cli doctor fix`, which repairs the firewall rules and the permission for the sandbox, and
//! starts the service.

#[cfg(unix)]
use std::path::Path;
use std::path::PathBuf;

use color_eyre::eyre::{Result, WrapErr, bail};
use engine::util::io::sync_dir;
use serde::{Deserialize, Serialize};

use super::{
    accounts::{self, Accounts, CORE, SERVERS},
    config::Config,
    folders,
    paths::Paths,
    sandbox, service,
};
use crate::{
    cli::{
        Done,
        ui::{Mark, Ui},
    },
    network::firewall,
    update::versions::copy_synced,
    util::write_private,
};

/// The helper `amberite-core` runs through `sudo` to become `amberite-servers`, and the only program the
/// sudoers file allows. It prints its pid, which the program it runs keeps, so Core knows which
/// process is Java. What that program prints goes to stderr, which Core points at a file.
#[cfg(unix)]
pub const HELPER: &str = "/usr/local/lib/amberite-core/run-as-servers";

#[cfg(unix)]
const HELPER_SCRIPT: &str = "#!/bin/sh\n\
# Installed by `core-cli setup`. sudoers lets the amberite-core account run this, only as
# amberite-servers.\n\
umask 007\n\
echo $$\n\
exec \"$@\" >&2\n";

#[cfg(unix)]
const SUDOERS: &str = "/etc/sudoers.d/amberite-core";

/// What setup recorded, in `db/install.toml`. Only `amberite-core` and admins can read it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstallRecord {
    /// The OS id of the account that ran setup: a uid on Linux and macOS, a SID on Windows.
    /// Recorded explicitly, so `sudo` or SSH cannot confuse who it is. Only this account and
    /// `amberite-core` may open the local socket.
    pub owner: String,
    /// Core's port when setup opened the firewall, so uninstall closes the same rule.
    pub port: u16,
    /// Windows: the password of `amberite-servers`, which Core needs to log on as it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub servers_password: Option<String>,
}

impl InstallRecord {
    /// The record, or `None` when Core was never set up on this data folder. An account
    /// that cannot read it is told so: only `amberite-core` and admins may.
    pub fn load(paths: &Paths) -> Result<Option<Self>> {
        let path = paths.install_record();
        match std::fs::read_to_string(&path) {
            Ok(text) => {
                Ok(Some(toml::from_str(&text).wrap_err_with(|| {
                    format!("{} is not valid", path.display())
                })?))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                Ok(None)
            }
            Err(error)
                if error.kind() == std::io::ErrorKind::PermissionDenied =>
            {
                bail!(
                    "Core is set up on this machine and its data folder belongs to the {CORE} account. \
                     Use the service, or the core-cli commands, instead of running Core yourself"
                )
            }
            Err(error) => Err(error)
                .wrap_err_with(|| format!("could not read {}", path.display())),
        }
    }

    fn save(&self, paths: &Paths, accounts: &Accounts) -> Result<()> {
        // Windows: `db/` lets only `amberite-core` and admins in, and the file inherits that.
        #[cfg(windows)]
        let _ = accounts;
        write_private(
            &paths.install_record(),
            toml::to_string(self)?.as_bytes(),
            |_file| {
                #[cfg(unix)]
                std::os::unix::fs::fchown(
                    _file,
                    Some(accounts.core.uid),
                    Some(accounts.core.gid),
                )?;
                Ok(())
            },
        )?;
        Ok(())
    }
}

/// `core-cli setup`, which the installer runs once. `owner` names the account that may use the
/// CLI; by default the one that ran setup (through `sudo`, the one that ran `sudo`). Run again
/// on a Core that runs, it changes nothing and points at `core-cli doctor`, which repairs; on one
/// that does not, it runs in full but keeps the owner. With `add_path`, `core-cli` is put on PATH.
pub fn setup(
    ui: &Ui,
    owner: Option<&str>,
    allow_downgrade: bool,
    add_path: bool,
) -> Result<Done> {
    ui.begin();
    refuse_data_dir_override("setup")?;
    if !is_admin() && elevates(ui) {
        // Named, so the owner is this account whoever's rights the prompt is answered with.
        let owner = match owner {
            Some(owner) => owner.to_owned(),
            None => accounts::current_id()?,
        };
        let mut args = vec!["setup".to_owned(), "--owner".to_owned(), owner];
        if allow_downgrade {
            args.push("--allow-downgrade".into());
        }
        if !add_path {
            args.push("--no-modify-path".into());
        }
        let (exit, printed) = run_as_admin(ui, &args)?;
        return Ok(relay(ui, &printed, exit));
    }
    require_admin("core-cli setup")?;
    let config = Config::load()?;
    let paths = Paths::new(&config.data_dir);
    // A record that does not parse is one setup was stopped while writing: write it again. One
    // that cannot be read is not replaced, or the owner would be.
    let record = match InstallRecord::load(&paths) {
        Ok(record) => record,
        Err(error) if error.downcast_ref::<toml::de::Error>().is_some() => {
            ui.say(Mark::Warning, format!("{error:#}. Setting it up again."));
            None
        }
        Err(error) => return Err(error),
    };
    // The owner is chosen once, by the first setup.
    let asked = owner.map(accounts::id_of).transpose()?;
    let kept = record.map(|record| record.owner);
    let not_applied =
        matches!((&asked, &kept), (Some(asked), Some(kept)) if asked != kept);
    let warn_owner = || {
        if not_applied {
            ui.say(
                Mark::Warning,
                "The owner stays as chosen when Amberite Core was first set up. Setting up again does not change it.",
            );
        }
    };
    // Whole only with its accounts too: Core says to run setup again when they are missing. And
    // only while the service runs: setup stops Core first, so one that stopped part way, with
    // passwords the service does not have yet, runs again in full.
    if service::state() == service::State::Running
        && kept.is_some()
        && Accounts::find()?.is_some()
    {
        ui.say(Mark::Done, "Already set up on this computer");
        warn_owner();
        ui.outro("Check it, and repair what is wrong, with: core-cli doctor");
        return Ok(Done::ok(&serde_json::json!({ "set_up": false })));
    }
    if !allow_downgrade {
        refuse_older_than_active(&paths)?;
    }

    // Core must not run while its binary is replaced and its folders change hands. The binary
    // goes first, so a replacement that fails has not touched any account or password.
    stop_core_with_no_servers(&paths, "setup")?;
    let exe = match install_binary() {
        Ok(exe) => exe,
        Err(error) => {
            let _ = service::start();
            return Err(error);
        }
    };
    ui.say(Mark::Done, format!("Program: {}", exe.display()));
    let on_path = add_path
        && match path::add(&exe) {
            Ok(done) => {
                ui.say(Mark::Done, format!("PATH: {done}"));
                true
            }
            Err(error) => {
                ui.say(
                    Mark::Warning,
                    format!("PATH: core-cli was not added ({error:#})"),
                );
                false
            }
        };
    // The program just set up runs, not a version an earlier Core updated to. It is at least
    // as new as that one (see `refuse_older_than_active`), unless the owner allowed the
    // downgrade.
    crate::update::versions::save(&paths, None)?;
    let created = accounts::create()?;
    ui.say(
        Mark::Done,
        format!(
            "Users on this computer: {CORE}, {SERVERS}, which nobody can sign in to"
        ),
    );
    warn_owner();
    let owner = match kept.or(asked) {
        Some(owner) => owner,
        None => accounts::current_id()?,
    };
    ui.say(
        Mark::Done,
        format!("Owner: {owner} may use the core-cli command"),
    );
    #[cfg(unix)]
    {
        install_sudoers()?;
        ui.say(
            Mark::Done,
            format!(
                "sudoers: {CORE} may run {HELPER} as {SERVERS}, nothing else"
            ),
        );
    }

    folders::create(&paths, Some(&created.accounts))?;
    ui.say(
        Mark::Done,
        format!("Data folder: {}", paths.root().display()),
    );
    InstallRecord {
        owner,
        port: config.port,
        #[cfg(windows)]
        servers_password: Some(created.servers_password.clone()),
        #[cfg(not(windows))]
        servers_password: None,
    }
    .save(&paths, &created.accounts)?;

    match sandbox::allow(&paths) {
        Ok(true) => ui.say(
            Mark::Done,
            "AppArmor: allowed Amberite Core to run servers in a sandbox",
        ),
        Ok(false) => {}
        Err(error) => ui.say(
            Mark::Warning,
            format!(
                "AppArmor: could not allow Amberite Core to run servers in a sandbox ({error:#}). Try again with: sudo core-cli doctor fix"
            ),
        ),
    }
    for line in firewall::open(config.port)? {
        ui.say(Mark::Done, format!("Firewall: {line}"));
    }
    // Not `config.crash_reports`: that is this process's setting, and the service reads its own.
    ui.say(
        Mark::Info,
        format!(
            "Crash reports go to Amberite unless {} says crash_reports = false. A change applies when Core next starts.",
            paths.config_file().display()
        ),
    );

    #[cfg(windows)]
    let core_password = Some(created.core_password.as_str());
    #[cfg(not(windows))]
    let core_password = None;
    match service::register(&exe, core_password) {
        Ok(line) => ui.say(Mark::Done, format!("Service: {line}")),
        Err(error) => bail!("could not register the service: {error:#}"),
    }
    // A terminal open before setup does not see the new PATH; the full path works in any.
    // PowerShell, Windows' own terminal, runs a quoted path only after `&`.
    let exe = exe.display();
    ui.outro(match (cfg!(windows), on_path) {
        (true, true) => {
            "Set up. Next, in a new terminal: core-cli login".to_owned()
        }
        (true, false) => format!("Set up. Next: & \"{exe}\" login"),
        (false, true) => {
            "Set up. Next, as yourself and without sudo: core-cli login"
                .to_owned()
        }
        (false, false) => {
            format!(
                "Set up. Next, as yourself and without sudo: \"{exe}\" login"
            )
        }
    });
    Ok(Done::ok(&serde_json::json!({ "set_up": true })))
}

/// What `core-cli uninstall` was asked to do.
pub struct Removal {
    pub remove_data: bool,
    pub keep_data: bool,
    pub yes: bool,
    /// Take `core-cli` off PATH, as setup put it there.
    pub path: bool,
}

/// `core-cli uninstall`. Refuses while a server runs, because it runs as an account this
/// removes. The data folder (worlds, backups, everything) stays unless `remove_data`; in a
/// terminal, with neither flag, the person is asked.
pub fn uninstall(ui: &Ui, removal: Removal) -> Result<Done> {
    ui.begin();
    refuse_data_dir_override("uninstall")?;
    let admin = is_admin();
    if !admin && !elevates(ui) {
        require_admin("core-cli uninstall")?;
    }
    let Removal {
        remove_data,
        keep_data,
        yes,
        path,
    } = removal;
    // Only an admin may read the settings and the record. Before that, what is shown is what
    // they are unless changed.
    let config = if admin {
        Config::load()?
    } else {
        Config::load().unwrap_or_else(|_| Config::unread())
    };
    let paths = Paths::new(&config.data_dir);
    let record = if admin {
        InstallRecord::load(&paths)?
    } else {
        None
    };
    let folder = paths.root().display().to_string();

    let remove_data = if remove_data || keep_data || yes || !ui.terminal() {
        remove_data
    } else {
        ui.select(
            &format!(
                "What should happen to the servers, worlds and backups in {folder}?"
            ),
            &[
                (
                    false,
                    "Keep them".to_owned(),
                    "setting Amberite Core up again finds them".to_owned(),
                ),
                (
                    true,
                    "Delete them".to_owned(),
                    "there is no undo".to_owned(),
                ),
            ],
            "Pass --keep-data or --remove-data",
        )?
    };
    let port = record.as_ref().map_or(config.port, |record| record.port);
    let question = if remove_data {
        "Remove Amberite Core, and delete every server, world and backup?"
    } else {
        "Remove Amberite Core from this computer?"
    };
    if !yes && ui.terminal() {
        ui.say(Mark::Warning, removes(remove_data, port, &folder, path));
    }
    if !yes && !ui.confirm(question, "--yes")? {
        ui.outro("Nothing changed.");
        return Ok(Done::ok(&serde_json::json!({ "uninstalled": false })));
    }
    if !admin {
        let data = if remove_data {
            "--remove-data"
        } else {
            "--keep-data"
        };
        let mut args = ["uninstall", "--yes", data].map(String::from).to_vec();
        if !path {
            args.push("--no-modify-path".into());
        }
        let (exit, printed) = run_as_admin(ui, &args)?;
        return Ok(relay(ui, &printed, exit));
    }

    let spinner = ui.spinner("Stopping Amberite Core");
    if let Err(error) = stop_core_with_no_servers(&paths, "uninstall")
        .and_then(|()| service::unregister())
    {
        spinner.clear();
        return Err(error.wrap_err("Amberite Core is still set up"));
    }
    spinner.done("Service: removed");

    for line in firewall::close(port)? {
        ui.say(Mark::Done, format!("Firewall: {line}"));
    }
    if sandbox::is_allowed() {
        sandbox::forbid()?;
        ui.say(Mark::Done, "AppArmor: removed the profile");
    }

    #[cfg(unix)]
    {
        for path in [SUDOERS, HELPER] {
            crate::util::if_present(std::fs::remove_file(path))
                .wrap_err_with(|| format!("could not remove {path}"))?;
        }
        ui.say(
            Mark::Done,
            format!("sudoers: removed {SUDOERS} and {HELPER}"),
        );
    }
    let program = program_path();
    if path {
        match path::remove(&program) {
            Ok(Some(done)) => ui.say(Mark::Done, format!("PATH: {done}")),
            Ok(None) => {}
            Err(error) => ui.say(
                Mark::Warning,
                format!("PATH: core-cli was not removed ({error:#})"),
            ),
        }
    }
    if let Some(dir) = program.parent()
        && dir.exists()
    {
        match std::fs::remove_dir_all(dir) {
            Ok(()) => ui.say(
                Mark::Done,
                format!("Program: removed {}", dir.display()),
            ),
            Err(error) => ui.say(
                Mark::Warning,
                format!(
                    "Program: could not remove {} ({error}). Delete it by hand.",
                    dir.display()
                ),
            ),
        }
    }

    accounts::remove()?;
    ui.say(
        Mark::Done,
        format!("Users on this computer: removed {CORE}, {SERVERS}"),
    );

    let mut left = None;
    if remove_data {
        // The key that takes this Core off its account goes with the folder: use it first.
        left = left_account(&paths, config.backend_url.as_deref());
        if paths.root().exists() {
            std::fs::remove_dir_all(paths.root())
                .wrap_err_with(|| format!("could not remove {folder}"))?;
        }
        ui.say(Mark::Done, format!("Data folder: removed {folder}"));
        match left {
            Some(true) => ui.say(
                Mark::Done,
                "Amberite account: this Amberite Core is removed from it",
            ),
            Some(false) => ui.say(
                Mark::Warning,
                "Amberite could not be told. Remove this Amberite Core there too, under Settings, Cores.",
            ),
            None => {}
        }
    } else {
        ui.say(
            Mark::Info,
            format!(
                "Data folder: kept {folder}, with every server, world and backup. Delete it by hand when you no longer want them."
            ),
        );
    }
    ui.outro("Uninstalled");
    // `left_account` is false when Amberite was not told, so the account still lists this Core,
    // and null when there was no account to leave or the data was kept.
    Ok(Done::ok(&serde_json::json!({
        "uninstalled": true,
        "data_removed": remove_data,
        "left_account": left,
    })))
}

/// What uninstalling removes, and what it keeps, to read before saying yes. Only deleting the
/// data folder takes this Core off its Amberite account: the folder holds the key that does.
fn removes(remove_data: bool, port: u16, folder: &str, path: bool) -> String {
    let program = program_path();
    let on_path = path::shown(&program);
    let program = program.parent().unwrap_or(&program);
    let mut lines = vec![
        "This removes:".to_owned(),
        format!("  Service: {}", service::NAME),
        format!(
            "  Firewall: the rules for TCP and UDP {port} and the server ports {}-{}",
            firewall::SERVER_PORTS.start(),
            firewall::SERVER_PORTS.end()
        ),
        format!("  Users on this computer: {CORE}, {SERVERS}"),
        format!("  Program: {}", program.display()),
    ];
    if path {
        lines.push(format!("  PATH: {on_path}"));
    }
    #[cfg(unix)]
    lines.push(format!("  sudoers: {SUDOERS} and its helper {HELPER}"));
    if sandbox::is_allowed() {
        lines.push("  AppArmor: the profile for the sandbox".to_owned());
    }
    if remove_data {
        lines.extend([
            format!(
                "  Data folder: {folder}, with every server, world and backup"
            ),
            "  Amberite account: this Amberite Core is removed from it"
                .to_owned(),
        ]);
    } else {
        lines.extend([
            format!("It keeps the data folder, {folder}."),
            "This Amberite Core stays in your Amberite account until you remove it there or set it up again.".to_owned(),
        ]);
    }
    lines.join("\n")
}

/// Take the Core on this data folder off its account, before the folder goes. `None` when it
/// is not paired or has no database, `Some(false)` when the backend could not be told. The
/// database is only read, never migrated: this binary may be older than the Core that last
/// wrote it.
fn left_account(paths: &Paths, backend_url: Option<&str>) -> Option<bool> {
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

    let database = paths.database();
    if !database.exists() {
        return None;
    }
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return Some(false);
    };
    runtime.block_on(async {
        let options = SqliteConnectOptions::new()
            .filename(&database)
            .read_only(true);
        let Ok(db) = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
        else {
            return Some(false);
        };
        let left = crate::api::pairing::leave(&db, backend_url).await;
        db.close().await;
        left.unwrap_or(Some(false))
    })
}

/// Refuse to install a binary older than the version Core updated itself to: that version may
/// have migrated the database past what this binary can open, and it would be a downgrade.
fn refuse_older_than_active(paths: &Paths) -> Result<()> {
    let current = crate::update::current();
    if let Some(state) = crate::update::versions::load(paths)?
        && semver::Version::parse(&state.active)
            .is_ok_and(|active| active > current)
    {
        bail!(
            "Amberite Core has updated itself to {}, newer than this core-cli ({current}), and may have changed its database past what {current} can open. Run setup with core-cli {} or newer, or pass --allow-downgrade to set up {current} anyway",
            state.active,
            state.active
        );
    }
    Ok(())
}

/// What an admin does works on this machine's data folder only, never a development one.
pub fn refuse_data_dir_override(command: &str) -> Result<()> {
    if super::dev::active() {
        bail!(
            "in a dev stack the dev runner runs Amberite Core, so core-cli {command} does not run here. Use core start and core stop"
        );
    }
    if std::env::var_os("CORE_DATA_DIR").is_some() {
        bail!(
            "core-cli {command} always uses this machine's data folder. Unset CORE_DATA_DIR and run it again"
        );
    }
    Ok(())
}

/// Stop Core, then refuse while any server runs: it runs as an account `command` changes.
/// Servers outlive Core, so checking after the stop is exact, and no start can slip in between.
/// When servers run, Core is started again so they can be stopped through it.
fn stop_core_with_no_servers(paths: &Paths, command: &str) -> Result<()> {
    service::stop()?;
    let running = tokio::runtime::Runtime::new()?
        .block_on(crate::servers::running(paths));
    if !running.as_ref().is_ok_and(Vec::is_empty) {
        let _ = service::start();
        let running = running?;
        bail!(
            "these servers are still running: {}. Stop them first with core-cli stop --all{}, then run {command} again",
            running.join(", "),
            if cfg!(unix) { " (without sudo)" } else { "" }
        );
    }
    Ok(())
}

/// Whether this process may change the machine: root, or an elevated admin on Windows.
pub fn is_admin() -> bool {
    #[cfg(unix)]
    let admin = nix::unistd::geteuid().is_root();
    #[cfg(windows)]
    let admin = super::win::is_admin();
    admin
}

/// Where an admin runs a command on Windows, to begin a sentence that tells someone to.
const ADMIN_TERMINAL: &str =
    "In a terminal opened with \"Run as administrator\"";

/// A step whose command asks for admin rights by itself where it can: on Windows, from a
/// terminal, it shows the UAC prompt. Elsewhere as [`as_admin`].
pub fn admin_step(step: &str, command: &str) -> String {
    if cfg!(windows) {
        format!("{step}: {command}")
    } else {
        as_admin(step, command)
    }
}

/// On Windows, from a terminal, a command that needs admin rights asks for them with the UAC
/// prompt, once every question is answered, and runs again as admin.
pub fn elevates(ui: &Ui) -> bool {
    cfg!(windows) && ui.terminal()
}

/// Run this program again as admin with `args`, through the UAC prompt, and wait for it. It
/// prints to a file, plain or with `--json` as `args` say, which is returned with its exit
/// code. Windows only: see [`elevates`].
pub fn run_as_admin(ui: &Ui, args: &[String]) -> Result<(u8, String)> {
    #[cfg(windows)]
    {
        // The elevated child creates the file itself: see `redirect_output`.
        let folder = tempfile::Builder::new()
            .prefix("amberite-core-")
            .tempdir()?;
        let output = folder.path().join("output.txt");
        let mut line =
            vec!["--elevated-output".to_owned(), output.display().to_string()];
        line.extend(args.iter().cloned());
        let spinner = ui.spinner("Running as admin");
        let ran = super::win::run_elevated(
            &std::env::current_exe()?,
            &super::win::command_line(&line),
        );
        spinner.clear();
        let Some(code) = ran.wrap_err("could not run as admin")? else {
            bail!("Admin rights were declined. Nothing changed.");
        };
        let printed = std::fs::read_to_string(&output).unwrap_or_default();
        Ok((u8::try_from(code).unwrap_or(1), printed))
    }
    #[cfg(not(windows))]
    {
        let _ = (ui, args);
        bail!("only Windows asks for admin rights; run it with sudo")
    }
}

/// Show what a command run as admin printed, in the frame this one has open: its lines, the
/// last one where this command's own last line goes.
pub fn relay(ui: &Ui, printed: &str, exit: u8) -> Done {
    let lines: Vec<&str> = printed
        .lines()
        .filter(|line| !line.trim().is_empty())
        .collect();
    match lines.split_last() {
        Some((last, rest)) => {
            if !rest.is_empty() {
                ui.say(Mark::Done, rest.join("\n"));
            }
            if exit == 0 {
                ui.outro(last);
            } else {
                ui.abort(last.strip_prefix("Error: ").unwrap_or(last), None);
            }
        }
        None => ui.close(),
    }
    Done { json: None, exit }
}

/// A step that takes an admin, the command last so it can be copied: `Set it up with: sudo
/// core-cli setup`, or on Windows the same step led by where to run it. `step` is the words
/// before the command, such as `Set it up with`.
pub fn as_admin(step: &str, command: &str) -> String {
    if cfg!(windows) {
        let mut step = step.chars();
        let step: String = step
            .next()
            .map(|first| first.to_lowercase().chain(step).collect())
            .unwrap_or_default();
        format!("{ADMIN_TERMINAL}, {step}: {command}")
    } else {
        format!("{step}: sudo {command}")
    }
}

/// Refuse without admin rights, saying how to run `command` with them.
pub fn require_admin(command: &str) -> Result<()> {
    if !is_admin() {
        let next = if cfg!(windows) {
            as_admin("Run it again with", command)
        } else {
            format!("Run it with sudo: sudo {command}")
        };
        return Err(crate::cli::client::Stuck {
            what: "This needs an admin.".into(),
            next,
        }
        .into());
    }
    Ok(())
}

/// Where setup puts the binary the service runs. Only admins can change it.
fn program_path() -> PathBuf {
    if cfg!(windows) {
        std::env::var_os("ProgramFiles")
            .map_or_else(|| PathBuf::from(r"C:\Program Files"), PathBuf::from)
            .join("amberite-core")
            .join("core-cli.exe")
    } else {
        PathBuf::from("/usr/local/lib/amberite-core/core-cli")
    }
}

/// Copy this binary to `program_path`, unless it already runs from there. On Linux and macOS it
/// is 0755 whatever mode the build gave it, so only root can change it.
fn install_binary() -> Result<PathBuf> {
    let target = program_path();
    let current = std::env::current_exe()?;
    if dunce::canonicalize(&current).ok() != dunce::canonicalize(&target).ok() {
        let dir = target.parent().expect("the program has a folder");
        std::fs::create_dir_all(dir)?;
        let staged = dir.join("core-cli.new");
        copy_synced(&current, &staged)?;
        std::fs::rename(&staged, &target).wrap_err_with(|| {
            format!(
                "could not replace {}. A running server still uses it; stop every server and run setup again",
                target.display()
            )
        })?;
        sync_dir(dir)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(
            &target,
            std::fs::Permissions::from_mode(0o755),
        )?;
    }
    Ok(target)
}

#[cfg(unix)]
fn install_sudoers() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;

    let helper = Path::new(HELPER);
    std::fs::create_dir_all(helper.parent().expect("the helper has a folder"))?;
    // Before it has its name, as a running server may start it at any moment.
    write_private(helper, HELPER_SCRIPT.as_bytes(), |file| {
        file.set_permissions(std::fs::Permissions::from_mode(0o755))
    })?;

    // sudo skips files in sudoers.d with a dot in their name, so a half-written file is never
    // read. A file visudo rejects would break sudo for everyone, so it is checked first.
    let staged = format!("{SUDOERS}.new");
    write_private(
        Path::new(&staged),
        format!("{CORE} ALL=({SERVERS}) NOPASSWD: {HELPER}\n").as_bytes(),
        |file| file.set_permissions(std::fs::Permissions::from_mode(0o440)),
    )?;
    let checked = std::process::Command::new("visudo")
        .args(["-cf", &staged])
        .output()?;
    if !checked.status.success() {
        let _ = std::fs::remove_file(&staged);
        bail!(
            "visudo rejected the sudoers file: {}",
            String::from_utf8_lossy(&checked.stderr).trim()
        );
    }
    std::fs::rename(&staged, SUDOERS)?;
    sync_dir(Path::new(SUDOERS).parent().expect("it is in a folder"))?;
    Ok(())
}

/// `core-cli` on PATH: the program's folder on the system PATH on Windows, a link in
/// /usr/local/bin on Linux and macOS. Each says what it did, ready to print.
mod path {
    use std::path::Path;

    use color_eyre::eyre::Result;

    #[cfg(windows)]
    const ENVIRONMENT: &str =
        r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";
    #[cfg(unix)]
    const LINK: &str = "/usr/local/bin/core-cli";

    /// What uninstall takes off PATH for `program`, to list before it does.
    pub fn shown(program: &Path) -> String {
        if cfg!(windows) {
            program.parent().unwrap_or(program).display().to_string()
        } else {
            "/usr/local/bin/core-cli".to_owned()
        }
    }

    #[cfg(windows)]
    pub fn add(program: &Path) -> Result<String> {
        use windows_sys::Win32::System::Registry::HKEY_LOCAL_MACHINE;

        use crate::daemon::win;

        let dir = shown(program);
        let path =
            win::registry_string(HKEY_LOCAL_MACHINE, ENVIRONMENT, "Path")?;
        let Some(path) = with_dir(&path, &dir) else {
            return Ok(format!("already has {dir}"));
        };
        win::set_registry_expand_string(
            HKEY_LOCAL_MACHINE,
            ENVIRONMENT,
            "Path",
            &path,
        )?;
        win::environment_changed();
        Ok(format!("added {dir}"))
    }

    #[cfg(windows)]
    pub fn remove(program: &Path) -> Result<Option<String>> {
        use windows_sys::Win32::System::Registry::HKEY_LOCAL_MACHINE;

        use crate::daemon::win;

        let dir = shown(program);
        let path =
            win::registry_string(HKEY_LOCAL_MACHINE, ENVIRONMENT, "Path")?;
        let Some(path) = without_dir(&path, &dir) else {
            return Ok(None);
        };
        win::set_registry_expand_string(
            HKEY_LOCAL_MACHINE,
            ENVIRONMENT,
            "Path",
            &path,
        )?;
        win::environment_changed();
        Ok(Some(format!("removed {dir}")))
    }

    #[cfg(unix)]
    pub fn add(program: &Path) -> Result<String> {
        match std::fs::read_link(LINK) {
            Ok(target) if target == program => {
                return Ok(format!("already has {LINK}"));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            // Someone else's file or link, which is not this one's to replace.
            _ => color_eyre::eyre::bail!("{LINK} is another program"),
        }
        std::fs::create_dir_all("/usr/local/bin")?;
        std::os::unix::fs::symlink(program, LINK)?;
        Ok(format!("added {LINK}"))
    }

    #[cfg(unix)]
    pub fn remove(program: &Path) -> Result<Option<String>> {
        match std::fs::read_link(LINK) {
            Ok(target) if target == program => {
                std::fs::remove_file(LINK)?;
                Ok(Some(format!("removed {LINK}")))
            }
            _ => Ok(None),
        }
    }

    /// `path` with `dir` added at its end, or `None` when it already has it.
    #[cfg(any(windows, test))]
    pub fn with_dir(path: &str, dir: &str) -> Option<String> {
        if path.split(';').any(|entry| same(entry, dir)) {
            return None;
        }
        let path = path.trim_end_matches(';');
        Some(if path.is_empty() {
            dir.to_owned()
        } else {
            format!("{path};{dir}")
        })
    }

    /// `path` without `dir`, or `None` when it does not have it.
    #[cfg(any(windows, test))]
    pub fn without_dir(path: &str, dir: &str) -> Option<String> {
        let kept: Vec<&str> =
            path.split(';').filter(|entry| !same(entry, dir)).collect();
        (kept.len() < path.split(';').count()).then(|| kept.join(";"))
    }

    /// Windows paths ignore case and a trailing backslash.
    #[cfg(any(windows, test))]
    fn same(entry: &str, dir: &str) -> bool {
        entry
            .trim()
            .trim_end_matches('\\')
            .eq_ignore_ascii_case(dir.trim_end_matches('\\'))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::update::versions::{self, State};

    #[test]
    fn path_gets_the_program_folder_once_and_loses_only_it() {
        let dir = r"C:\Program Files\amberite-core";
        assert_eq!(
            path::with_dir(r"C:\Windows;C:\Tools;", dir).as_deref(),
            Some(r"C:\Windows;C:\Tools;C:\Program Files\amberite-core")
        );
        assert_eq!(path::with_dir("", dir).as_deref(), Some(dir));
        assert_eq!(
            path::with_dir(r"C:\Windows;c:\program files\Amberite-Core\", dir),
            None
        );
        assert_eq!(
            path::without_dir(
                r"C:\Windows;C:\Program Files\amberite-core;C:\Tools",
                dir
            )
            .as_deref(),
            Some(r"C:\Windows;C:\Tools")
        );
        assert_eq!(path::without_dir(r"C:\Windows", dir), None);
    }

    #[test]
    fn uninstall_says_the_account_keeps_the_core_unless_the_data_goes() {
        let kept = removes(false, 16662, "data", true);
        assert!(kept.contains("TCP and UDP 16662"), "{kept}");
        assert!(!kept.contains("Data folder:"), "{kept}");
        assert!(
            kept.ends_with("until you remove it there or set it up again.")
        );
        assert!(kept.contains("  PATH: "), "{kept}");
        assert!(!removes(false, 16662, "data", false).contains("PATH"));
        let deleted = removes(true, 16662, "data", true);
        assert!(
            deleted.contains(
                "Data folder: data, with every server, world and backup"
            ),
            "{deleted}"
        );
        assert!(
            deleted.ends_with(
                "Amberite account: this Amberite Core is removed from it"
            ),
            "{deleted}"
        );
        assert!(!deleted.contains("account until"), "{deleted}");
    }

    #[test]
    fn a_setup_older_than_the_active_version_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path());
        assert!(refuse_older_than_active(&paths).is_ok());
        versions::save(&paths, Some(&State::update("0.0.1", "99.0.0", None)))
            .unwrap();
        assert!(refuse_older_than_active(&paths).is_err());
        versions::save(&paths, Some(&State::update("99.0.0", "0.0.1", None)))
            .unwrap();
        assert!(refuse_older_than_active(&paths).is_ok());
    }
}
