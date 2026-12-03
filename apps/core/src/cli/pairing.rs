//! `copal pair` and `copal unpair`: joining this Core to an Amberite account, and leaving it.

use std::time::Duration;

use color_eyre::eyre::Result;
use contracts::{
    Empty,
    core::{GetPairing, PairingStatus, RequestPairingCode, Unpair},
};

use super::{
    Client, Done,
    call::call,
    status::paired,
    ui::{self, Mark, Ui},
};
use crate::access::pairing::time_left;

/// `copal pair`: show the code, then wait until it is approved in the App, opening the App on
/// Enter. Outside a terminal, and with `no_wait`, it shows the code and leaves: `copal status`
/// says when it is approved.
pub async fn pair(ui: &Ui, client: &Client, no_wait: bool) -> Result<Done> {
    ui.begin();
    let mut status = call::<GetPairing>(client, &(), &(), Empty).await?;
    if status.paired {
        ui.say(Mark::Done, paired(&status));
        ui.outro("To pair another account, first run: copal unpair");
        return Ok(Done::ok(&status));
    }
    if status.code.is_none() {
        let spinner = ui.spinner("Getting a code from Amberite");
        match call::<RequestPairingCode>(client, &(), &(), Empty).await {
            Ok(fresh) => {
                spinner.clear();
                status = fresh;
            }
            Err(error) => {
                spinner.clear();
                return Err(error.wrap_err("Could not get a pairing code"));
            }
        }
    }
    // Approved while it asked for a code.
    if status.paired {
        ui.say(Mark::Done, paired(&status));
        ui.close();
        return Ok(Done::ok(&status));
    }
    if no_wait || !ui.terminal() {
        show(ui, &status, false);
        ui.outro("Check whether it is approved with: copal status");
        return Ok(Done::ok(&status));
    }
    #[cfg(unix)]
    let _restore = Restore::new();
    let mut enter = enter_presses();
    loop {
        show(ui, &status, true);
        let mut spinner = ui.spinner(WAITING);
        let shown = status.code.clone();
        let approved =
            approved_or_replaced(client, shown.clone(), status.expires_at);
        tokio::pin!(approved);
        let waited = loop {
            tokio::select! {
                waited = &mut approved => break Some(waited),
                Some(()) = enter.recv() => {
                    let Some(code) = &shown else { continue };
                    let link = link(code);
                    if !open(&link).await {
                        spinner.clear();
                        ui.say(Mark::Info, format!("Open {link} on the computer with Amberite"));
                        spinner = ui.spinner(WAITING);
                    }
                }
                _ = tokio::signal::ctrl_c() => break None,
            }
        };
        status = match waited {
            Some(Ok(status)) => status,
            Some(Err(error)) => {
                spinner.clear();
                return Err(error.wrap_err("Amberite Core stopped answering"));
            }
            None => {
                spinner.clear();
                ui.outro(
                    "Stopped waiting. The code still works. Check whether it is approved with: copal status",
                );
                return Ok(Done::ok(&status));
            }
        };
        if status.paired {
            spinner.done(paired(&status));
            ui.close();
            return Ok(Done::ok(&status));
        }
        if status.code.is_none() {
            spinner.failed("Code expired, and Amberite sent no new one");
            ui.outro("Try again with: copal pair");
            return Ok(Done::failed(&status));
        }
        spinner.done("Code expired. Here is a new one");
    }
}

const WAITING: &str = "Waiting for approval in Amberite";

/// The code to enter, how long it works, and in a terminal that waits, that Enter opens the App.
fn show(ui: &Ui, status: &PairingStatus, waiting: bool) {
    let (Some(code), Some(expires_at)) = (&status.code, status.expires_at)
    else {
        return;
    };
    let expires = format!(
        "Expires in {}. Only enter it if you started this pairing.",
        time_left(expires_at.timestamp())
    );
    if !ui.terminal() {
        ui.say(
            Mark::Info,
            format!(
                "Code: {code}\n{expires}\nEnter it in Amberite: Settings > Cores > Add Core\nOr open: {}",
                link(code)
            ),
        );
        return;
    }
    let last = if waiting {
        "Press Enter to open Amberite...".to_owned()
    } else {
        ui::dim(format!(
            "Or open {} on the computer with Amberite",
            link(code)
        ))
    };
    ui.say(
        Mark::Warning,
        format!(
            "First copy your one-time code: {}\n{expires}\n{last}",
            ui::bold(ui::paint(code, ui::Tone::Accent)),
        ),
    );
}

/// The link that opens Amberite on the approval of `code`.
fn link(code: &str) -> String {
    format!("amberite://approve/{code}")
}

/// Open `link` with what this OS opens links with. False when that failed.
async fn open(link: &str) -> bool {
    #[cfg(windows)]
    return crate::daemon::win::open(link).is_ok();
    #[cfg(not(windows))]
    {
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        tokio::process::Command::new(opener)
            .arg(link)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .await
            .is_ok_and(|status| status.success())
    }
}

/// Each Enter pressed. A read cannot be cancelled, so its thread is left behind when the
/// command ends; keys are read unechoed, so an Enter does not move the spinner.
fn enter_presses() -> tokio::sync::mpsc::UnboundedReceiver<()> {
    let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
    std::thread::spawn(move || {
        let term = console::Term::stderr();
        while let Ok(key) = term.read_key() {
            if key == console::Key::Enter && sender.send(()).is_err() {
                break;
            }
        }
    });
    receiver
}

/// The terminal's settings when the wait began, put back when it ends: on Linux and macOS a
/// key is read in raw mode, which a read still waiting when the command ends would leave on.
#[cfg(unix)]
struct Restore(Option<nix::sys::termios::Termios>);

#[cfg(unix)]
impl Restore {
    fn new() -> Self {
        Self(nix::sys::termios::tcgetattr(std::io::stdin()).ok())
    }
}

#[cfg(unix)]
impl Drop for Restore {
    fn drop(&mut self) {
        if let Some(settings) = &self.0 {
            let _ = nix::sys::termios::tcsetattr(
                std::io::stdin(),
                nix::sys::termios::SetArg::TCSANOW,
                settings,
            );
        }
    }
}

/// Wait until this Core is paired, or shows another code than `shown`, or `shown` ran out
/// with no code after it, which is a Core that cannot reach Amberite for another.
async fn approved_or_replaced(
    client: &Client,
    shown: Option<String>,
    expires_at: Option<chrono::DateTime<chrono::Utc>>,
) -> Result<PairingStatus> {
    // A new code takes Core a moment to get: only a longer gap is a code that will not come.
    let gone = expires_at.map(|at| at + chrono::Duration::seconds(30));
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let status = call::<GetPairing>(client, &(), &(), Empty).await?;
        if status.paired || (status.code.is_some() && status.code != shown) {
            return Ok(status);
        }
        if status.code.is_none()
            && gone.is_some_and(|gone| chrono::Utc::now() > gone)
        {
            return Ok(status);
        }
    }
}

/// `copal unpair`.
pub async fn unpair(ui: &Ui, client: &Client, yes: bool) -> Result<Done> {
    ui.begin();
    let status = call::<GetPairing>(client, &(), &(), Empty).await?;
    if !status.paired {
        ui.outro("Not paired. Pair it with: copal pair");
        return Ok(Done::ok(&status));
    }
    if !yes {
        if ui.terminal() {
            ui.say(
                Mark::Warning,
                "You won't reach this Core from your account anymore.\n\
                 Its servers and shares disconnect.\n\
                 Worlds and backups stay on this computer.",
            );
        }
        let question = match &status.owner {
            Some(owner) => format!("Unpair from {}?", super::safe(owner)),
            None => "Unpair this Core?".to_owned(),
        };
        if !ui.confirm(&question, "--yes")? {
            ui.outro("Nothing changed.");
            return Ok(Done::ok(&status));
        }
    }
    let spinner = ui.spinner("Unpairing");
    if let Err(error) = call::<Unpair>(client, &(), &(), Empty).await {
        spinner.clear();
        // Core said no, or said nothing: only the first is a Core that is still paired.
        return Err(if error.is::<super::client::Refused>() {
            error.wrap_err("Still paired")
        } else {
            error.wrap_err(
                "Unpairing was not confirmed. Check with: copal status",
            )
        });
    }
    spinner.done(match &status.owner {
        Some(owner) => format!("Unpaired from {}", super::safe(owner)),
        None => "Unpaired".to_owned(),
    });
    ui.close();
    // It worked whatever Core says next, so what it says next cannot fail it.
    let status = call::<GetPairing>(client, &(), &(), Empty).await.unwrap_or(
        PairingStatus {
            paired: false,
            owner: None,
            code: None,
            expires_at: None,
        },
    );
    Ok(Done::ok(&status))
}
