//! Panic reports to Sentry, shared by the App and the Core.

use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};

use sentry::protocol::{DebugImage, Event, Stacktrace};

static CLIENT: OnceLock<sentry::ClientInitGuard> = OnceLock::new();
static ENABLED: AtomicBool = AtomicBool::new(true);

/// Sends this process's panics to `dsn` from now on. Calls after the first do nothing. Dev and
/// test builds never send, so dev stacks stay out of the data; `AMBERITE_TELEMETRY=1` opts one in.
/// Call after any other panic hook is installed: the report goes first, then the hook it replaced.
pub fn start(dsn: &'static str, release: &'static str) {
    if cfg!(debug_assertions)
        && std::env::var("AMBERITE_TELEMETRY").as_deref() != Ok("1")
    {
        return;
    }
    CLIENT.get_or_init(|| client(dsn, release));
}

/// Follows a setting that can change while the process runs. Panics are not sent while it is off.
pub fn set_enabled(enabled: bool) {
    ENABLED.store(enabled, Ordering::Relaxed);
}

fn client(dsn: &'static str, release: &'static str) -> sentry::ClientInitGuard {
    // Sentry's reqwest client takes rustls's process default.
    crate::install_crypto_provider();
    let home = dirs::home_dir()
        .filter(|home| home.parent().is_some())
        .map(|home| home.to_string_lossy().into_owned());
    let guard = sentry::init((
        dsn,
        sentry::ClientOptions::new()
            .release(release)
            .send_default_pii(false)
            .before_send(move |mut event| {
                if !ENABLED.load(Ordering::Relaxed) {
                    return None;
                }
                // The contexts integration fills in the hostname.
                event.server_name = None;
                Some(match &home {
                    Some(home) => scrub_home(event, home),
                    None => event,
                })
            }),
    ));
    // Release builds are stripped, so without this two panics with one message look the same.
    let report = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(location) = info.location() {
            sentry::configure_scope(|scope| {
                scope.set_tag("location", location)
            });
        }
        report(info);
    }));
    guard
}

/// `event` with `home` written as `~` wherever a path or message could carry it.
fn scrub_home(mut event: Event<'static>, home: &str) -> Event<'static> {
    let scrub = |text: &mut String| {
        if text.contains(home) {
            *text = text.replace(home, "~");
        }
    };
    let scrub_frames = |stacktrace: &mut Option<Stacktrace>| {
        for frame in stacktrace.iter_mut().flat_map(|trace| &mut trace.frames) {
            frame.filename.iter_mut().for_each(scrub);
            frame.abs_path.iter_mut().for_each(scrub);
        }
    };
    event.message.iter_mut().for_each(scrub);
    event.tags.values_mut().for_each(scrub);
    event
        .logentry
        .iter_mut()
        .for_each(|entry| scrub(&mut entry.message));
    for exception in &mut event.exception.values {
        exception.value.iter_mut().for_each(scrub);
        scrub_frames(&mut exception.stacktrace);
    }
    scrub_frames(&mut event.stacktrace);
    for thread in &mut event.threads.values {
        scrub_frames(&mut thread.stacktrace);
    }
    for image in &mut event.debug_meta.to_mut().images {
        match image {
            DebugImage::Symbolic(image) => {
                scrub(&mut image.name);
                image.debug_file.iter_mut().for_each(scrub);
            }
            DebugImage::Apple(image) => scrub(&mut image.name),
            _ => {}
        }
    }
    event
}

#[cfg(test)]
mod tests {
    use std::borrow::Cow;

    use sentry::protocol::{Exception, Frame, SymbolicDebugImage};

    use super::*;

    #[test]
    fn home_becomes_a_tilde() {
        let home = r"C:\Users\someone";
        let event = Event {
            message: Some(format!(r"could not open {home}\file")),
            tags: [("location".into(), format!(r"{home}\.cargo\lib.rs:1:2"))]
                .into(),
            exception: vec![Exception {
                value: Some(format!(r"{home}\.amberite is locked")),
                stacktrace: Some(Stacktrace {
                    frames: vec![Frame {
                        abs_path: Some(format!(r"{home}\src\main.rs")),
                        filename: Some("main.rs".into()),
                        ..Default::default()
                    }],
                    ..Default::default()
                }),
                ..Default::default()
            }]
            .into(),
            debug_meta: Cow::Owned(sentry::protocol::DebugMeta {
                images: vec![DebugImage::Symbolic(SymbolicDebugImage {
                    name: format!(r"{home}\AppData\Local\Amberite\app.exe"),
                    arch: None,
                    image_addr: 0.into(),
                    image_size: 0,
                    image_vmaddr: 0.into(),
                    id: sentry::protocol::debugid::DebugId::default(),
                    code_id: None,
                    debug_file: None,
                })],
                ..Default::default()
            }),
            ..Default::default()
        };

        let event = scrub_home(event, home);

        assert_eq!(event.message.as_deref(), Some(r"could not open ~\file"));
        assert_eq!(event.tags["location"], r"~\.cargo\lib.rs:1:2");
        let exception = &event.exception.values[0];
        assert_eq!(exception.value.as_deref(), Some(r"~\.amberite is locked"));
        let frame = &exception.stacktrace.as_ref().unwrap().frames[0];
        assert_eq!(frame.abs_path.as_deref(), Some(r"~\src\main.rs"));
        assert_eq!(frame.filename.as_deref(), Some("main.rs"));
        let DebugImage::Symbolic(image) = &event.debug_meta.images[0] else {
            unreachable!()
        };
        assert_eq!(image.name, r"~\AppData\Local\Amberite\app.exe");
    }
}
