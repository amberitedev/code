//! Writes the server profile of each Forge and NeoForge build, which `copal-install` reads from the
//! build's installer, at launcher-meta's path in a folder. <https://github.com/amberitedev/meta>
//! runs it every few hours and publishes the folder.
//!
//! `cargo run -p server-meta -- --out <folder> [--force] [loader version ids...]`
//!
//! Builds that already have a profile are skipped, so a run only reads new installers.

mod remote;

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, ensure};
use copal_install::download::json;
use copal_install::installer::{Installer, installers};
use copal_install::loaders::Loader;
use copal_install::meta::forgelike;
use copal_install::meta::minecraft::{self, VersionManifest};
use copal_install::meta::profile::ProfileMetadata;
use futures::{StreamExt, stream};
use tokio::sync::OnceCell;

use crate::remote::Remote;

const LAUNCHER_META: &str = "https://launcher-meta.modrinth.com/";
const AT_ONCE: usize = 16;

/// Builds launcher-meta lists that cannot be installed, from Modrinth's generator.
const BLACKLIST: &[&str] = &[
    // The `data` field is `[]` though its type is a map.
    "1.12.2-14.23.5.2851",
    // Its Forge jar names no main class.
    "1.12.2-14.23.5.2852",
    // Listed upstream, but the installer returns 404.
    "1.20.1-47.1.7",
    "47.1.82",
    // The installer references a missing universal jar.
    "21.4.31-beta",
];

struct Job {
    /// launcher-meta's id of the loader version.
    id: String,
    /// Where its profile goes.
    path: PathBuf,
    game_version: String,
    url: String,
    installer: Installer,
}

/// Vanilla's version info by game version, each downloaded once.
type Vanilla = HashMap<String, (String, OnceCell<VersionManifest>)>;

#[tokio::main]
async fn main() -> Result<()> {
    rustls::crypto::ring::default_provider()
        .install_default()
        .ok();
    let mut out = None;
    let mut force = false;
    let mut only = Vec::new();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--out" => out = args.next().map(PathBuf::from),
            "--force" => force = true,
            _ => only.push(arg),
        }
    }

    let out = out.context("--out needs a folder")?;

    let remote = Remote::new()?;
    let temp = tempfile::tempdir()?;
    let temp = temp.path();
    let mut jobs = jobs(&remote, &out, temp).await?;
    jobs.retain(|job| only.is_empty() || only.contains(&job.id));
    jobs.retain(|job| force || !job.path.exists());
    println!("{} builds to generate", jobs.len());

    let minecraft: minecraft::Catalog = json(
        &remote,
        format!(
            "{LAUNCHER_META}minecraft/v{}/manifest.json",
            minecraft::CURRENT_FORMAT_VERSION
        ),
        temp,
    )
    .await?;
    let vanilla: Vanilla = minecraft
        .versions
        .into_iter()
        .map(|it| (it.id.to_string(), (it.url.to_string(), OnceCell::new())))
        .collect();

    let (remote, vanilla) = (&remote, &vanilla);
    let failed = stream::iter(&jobs)
        .map(async |job| {
            let generated = generate(remote, vanilla, job, temp).await;
            generated.with_context(|| job.path.display().to_string())
        })
        .buffer_unordered(AT_ONCE)
        .filter_map(async |generated| generated.err())
        .inspect(|error| println!("failed: {error:#}"))
        .count()
        .await;
    println!("{} generated", jobs.len() - failed);
    ensure!(failed == 0, "{failed} builds failed");
    Ok(())
}

/// Every Forge build from Minecraft 1.7.2, and every NeoForge build, that launcher-meta lists.
async fn jobs(remote: &Remote, out: &Path, temp: &Path) -> Result<Vec<Job>> {
    let mut jobs = Vec::new();
    for (loader, folder) in
        [(Loader::Forge, "forge"), (Loader::NeoForge, "neo")]
    {
        let installers = installers(remote, loader, temp).await?;
        let url = format!("{LAUNCHER_META}{folder}/v0/manifest.json");
        let manifest: forgelike::Manifest = json(remote, url, temp).await?;
        for game in manifest.game_versions {
            if loader == Loader::Forge
                && (game.id.starts_with("1.5") || game.id.starts_with("1.6"))
            {
                continue;
            }
            for version in game.loaders {
                let Some(installer) = installers.get(&version.id) else {
                    println!(
                        "skipped: {folder} {} has no installer",
                        version.id
                    );
                    continue;
                };
                if BLACKLIST.contains(&installer.version()) {
                    continue;
                }
                jobs.push(Job {
                    path: out
                        .join(folder)
                        .join("v0/versions")
                        .join(format!("{}.json", version.id)),
                    id: version.id,
                    game_version: game.id.clone(),
                    url: version.url.to_string(),
                    installer: installer.clone(),
                });
            }
        }
    }
    Ok(jobs)
}

#[expect(clippy::disallowed_methods, reason = "a generator, which runs again")]
async fn generate(
    remote: &Remote,
    vanilla: &Vanilla,
    job: &Job,
    temp: &Path,
) -> Result<()> {
    let (url, vanilla) = vanilla.get(&job.game_version).with_context(|| {
        format!("launcher-meta has no Minecraft {}", job.game_version)
    })?;
    let vanilla = vanilla
        .get_or_try_init(|| json(remote, url.clone(), temp))
        .await?;
    let profile: ProfileMetadata = json(remote, job.url.clone(), temp).await?;
    let server = job
        .installer
        .server_profile(remote, &profile, vanilla, temp)
        .await?;
    let mut json = serde_json::to_string(&server)?;
    json.push('\n');
    std::fs::create_dir_all(job.path.parent().context("no parent")?)?;
    std::fs::write(&job.path, json)?;
    Ok(())
}
