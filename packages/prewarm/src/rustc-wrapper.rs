//! Cargo runs every compile through this (`RUSTC_WRAPPER`). It keeps the checkout's folder out of
//! what rustc's incremental data depends on, so a copy of the data works in another checkout:
//! `-Zremap-cwd-prefix` for the folder it runs in, a relative `--out-dir` for the object file names
//! debug info records. Other compiles run as they are.
use std::{
    env,
    path::Path,
    process::{Command, exit},
};

fn main() {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let mut rustc = Command::new(&args[0]);
    let incremental = args
        .iter()
        .any(|arg| arg.to_string_lossy().starts_with("incremental="));
    if incremental {
        let folder =
            env::current_dir().expect("the folder Cargo runs rustc in");
        let mut previous = None;
        for arg in &args[1..] {
            let inside = Path::new(arg).strip_prefix(&folder);
            match inside {
                Ok(inside) if previous == Some("--out-dir".as_ref()) => {
                    rustc.arg(inside)
                }
                _ => rustc.arg(arg),
            };
            previous = Some(arg.as_os_str());
        }
        // The flag is unstable. Set here, no other crate or build script takes the compiler for a
        // nightly one.
        rustc
            .arg("-Zremap-cwd-prefix=.")
            .env("RUSTC_BOOTSTRAP", "1");
    } else {
        rustc.args(&args[1..]);
    }
    let status = rustc.status().expect("rustc starts");
    exit(status.code().unwrap_or(1));
}
