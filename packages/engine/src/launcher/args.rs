//! Minecraft CLI argument logic
use crate::instance::QuickPlayType;
use crate::launcher::QuickPlayVersion;
use crate::launcher::quick_play_version::QuickPlayServerVersion;
use crate::state::{MemorySettings, WindowSize};

use anyhow::Context;
use copal_install::meta::minecraft::{Argument, ArgumentValue, VersionType};
use copal_install::platform::classpath_separator;
use copal_install::rules::{QuickPlay, parse_rules};
use copal_sandbox::minecraft::JVM_ARGUMENTS;
use dunce::canonicalize;
use std::path::Path;
use uuid::Uuid;

// Replaces the space separator with a newline character, as to not split the arguments
const TEMPORARY_REPLACE_CHAR: &str = "\n";

const LAUNCHER_MANAGED_JVM_ARGUMENTS: &[&str] = &[
    "-Dmodrinth.internal.ipc.host",
    "-Dmodrinth.internal.ipc.port",
    "-Dmodrinth.internal.ipc.token",
];

fn quick_play(quick_play: &QuickPlayType) -> QuickPlay {
    match quick_play {
        QuickPlayType::None => QuickPlay::None,
        QuickPlayType::Singleplayer(_) => QuickPlay::World,
        QuickPlayType::Server(_) => QuickPlay::Server,
    }
}

pub fn get_jvm_arguments(
    arguments: Option<&[Argument]>,
    natives_path: &Path,
    libraries_path: &Path,
    version_name: &str,
    memory: MemorySettings,
    custom_args: Vec<String>,
    java_arch: &str,
    java_major_version: u32,
    quick_play_type: &QuickPlayType,
    quick_play_version: QuickPlayVersion,
) -> crate::Result<Vec<String>> {
    let mut parsed_arguments = Vec::new();

    if let Some(args) = arguments {
        parse_arguments(
            args,
            &mut parsed_arguments,
            |arg| {
                parse_jvm_argument(
                    arg.to_string(),
                    natives_path,
                    libraries_path,
                    version_name,
                    java_arch,
                )
            },
            java_arch,
            quick_play_type,
        )?;
        parsed_arguments
            .retain(|argument| !is_launcher_managed_jvm_argument(argument));
    }

    parsed_arguments.push(format!("-Xmx{}M", memory.maximum));
    parsed_arguments.push(format!(
        "-Dmodrinth.internal.quickPlay.serverVersion={}",
        serde_json::to_value(quick_play_version.server)?
            .as_str()
            .unwrap()
    ));
    if let QuickPlayType::Server(server) = quick_play_type
        && quick_play_version.server == QuickPlayServerVersion::Injected
    {
        let (host, port) = server.require_resolved()?;
        parsed_arguments.extend_from_slice(&[
            format!("-Dmodrinth.internal.quickPlay.host={host}"),
            format!("-Dmodrinth.internal.quickPlay.port={port}"),
        ]);
    }

    if java_major_version >= MIN_JAVA_FOR_BASE64_INTRINSICS_FLAG
        && !parsed_arguments
            .iter()
            .any(|arg| arg == DISABLE_BASE64_INTRINSICS)
    {
        parsed_arguments.push(DISABLE_BASE64_INTRINSICS.to_string());
    }

    for argument in custom_args {
        if argument.is_empty() {
            continue;
        }
        if is_launcher_managed_jvm_argument(&argument) {
            return Err(crate::ErrorKind::LauncherError(format!(
                "Java argument `{argument}` overrides a launcher-managed option"
            ))
            .into());
        }
        parsed_arguments.push(argument);
    }

    Ok(parsed_arguments)
}

// CVE-2026-114938
const DISABLE_BASE64_INTRINSICS: &str = "-XX:-UseBASE64Intrinsics";
const MIN_JAVA_FOR_BASE64_INTRINSICS_FLAG: u32 = 17;

fn parse_jvm_argument(
    mut argument: String,
    natives_path: &Path,
    libraries_path: &Path,
    version_name: &str,
    java_arch: &str,
) -> crate::Result<String> {
    argument.retain(|c| !c.is_whitespace());
    Ok(argument
        .replace(
            "${natives_directory}",
            &canonicalize(natives_path)
                .context(crate::ErrorKind::LauncherError(format!(
                    "specified natives path {} does not exist",
                    natives_path.display()
                )))?
                .to_string_lossy(),
        )
        .replace(
            "${library_directory}",
            &canonicalize(libraries_path)
                .context(crate::ErrorKind::LauncherError(format!(
                    "specified libraries path {} does not exist",
                    libraries_path.display()
                )))?
                .to_string_lossy(),
        )
        .replace("${classpath_separator}", classpath_separator(java_arch))
        .replace("${launcher_name}", "theseus")
        .replace("${launcher_version}", env!("CARGO_PKG_VERSION"))
        .replace("${version_name}", version_name))
}

fn is_launcher_managed_jvm_argument(argument: &str) -> bool {
    let argument_name = argument
        .find(['=', ':'])
        .map_or(argument, |separator| &argument[..separator]);
    let argument_name = match argument_name {
        "--class-path" | "-classpath" => "-cp",
        argument_name => argument_name,
    };

    JVM_ARGUMENTS.contains(&argument_name)
        || LAUNCHER_MANAGED_JVM_ARGUMENTS.contains(&argument_name)
        || argument.contains("${classpath}")
        || argument.contains("${natives_directory}")
        || argument.contains("${library_directory}")
}

#[allow(clippy::too_many_arguments)]
pub fn get_minecraft_arguments(
    arguments: Option<&[Argument]>,
    legacy_arguments: Option<&str>,
    access_token: &str,
    username: &str,
    uuid: Uuid,
    version: &str,
    asset_index_name: &str,
    game_directory: &Path,
    assets_directory: &Path,
    version_type: &VersionType,
    resolution: WindowSize,
    java_arch: &str,
    quick_play_type: &QuickPlayType,
    quick_play_version: QuickPlayVersion,
) -> crate::Result<Vec<String>> {
    let mut parsed_arguments = Vec::new();

    if let Some(arguments) = arguments {
        parse_arguments(
            arguments,
            &mut parsed_arguments,
            |arg| {
                parse_minecraft_argument(
                    arg,
                    access_token,
                    username,
                    uuid,
                    version,
                    asset_index_name,
                    game_directory,
                    assets_directory,
                    version_type,
                    resolution,
                    quick_play_type,
                )
            },
            java_arch,
            quick_play_type,
        )?;
    } else if let Some(legacy_arguments) = legacy_arguments {
        for x in legacy_arguments.split(' ') {
            parsed_arguments.push(parse_minecraft_argument(
                &x.replace(' ', TEMPORARY_REPLACE_CHAR),
                access_token,
                username,
                uuid,
                version,
                asset_index_name,
                game_directory,
                assets_directory,
                version_type,
                resolution,
                quick_play_type,
            )?);
        }
    }

    if let QuickPlayType::Server(server) = quick_play_type
        && quick_play_version.server == QuickPlayServerVersion::BuiltinLegacy
    {
        let (host, port) = server.require_resolved()?;
        parsed_arguments.extend_from_slice(&[
            "--server".to_string(),
            host.to_string(),
            "--port".to_string(),
            port.to_string(),
        ]);
    }

    Ok(parsed_arguments)
}

#[allow(clippy::too_many_arguments)]
fn parse_minecraft_argument(
    argument: &str,
    access_token: &str,
    username: &str,
    uuid: Uuid,
    version: &str,
    asset_index_name: &str,
    game_directory: &Path,
    assets_directory: &Path,
    version_type: &VersionType,
    resolution: WindowSize,
    quick_play_type: &QuickPlayType,
) -> crate::Result<String> {
    Ok(argument
        .replace("${accessToken}", access_token)
        .replace("${auth_access_token}", access_token)
        .replace("${auth_session}", access_token)
        .replace("${auth_player_name}", username)
        // TODO: add auth xuid eventually
        .replace("${auth_xuid}", "0")
        .replace("${auth_uuid}", &uuid.simple().to_string())
        .replace("${uuid}", &uuid.simple().to_string())
        .replace("${clientid}", "c4502edb-87c6-40cb-b595-64a280cf8906")
        .replace("${user_properties}", "{}")
        .replace("${user_type}", "msa")
        .replace("${version_name}", version)
        .replace("${assets_index_name}", asset_index_name)
        .replace("${game_directory}", &game_directory.to_string_lossy())
        .replace("${assets_root}", &assets_directory.to_string_lossy())
        .replace("${game_assets}", &assets_directory.to_string_lossy())
        .replace("${version_type}", version_type.as_str())
        .replace("${resolution_width}", &resolution.0.to_string())
        .replace("${resolution_height}", &resolution.1.to_string())
        .replace(
            "${quickPlaySingleplayer}",
            match quick_play_type {
                QuickPlayType::Singleplayer(world) => world,
                _ => "",
            },
        )
        .replace(
            "${quickPlayMultiplayer}",
            &match quick_play_type {
                QuickPlayType::Server(address) => address.to_string(),
                _ => "".to_string(),
            },
        ))
}

fn parse_arguments<F>(
    arguments: &[Argument],
    parsed_arguments: &mut Vec<String>,
    parse_function: F,
    java_arch: &str,
    quick_play_type: &QuickPlayType,
) -> crate::Result<()>
where
    F: Fn(&str) -> crate::Result<String>,
{
    for argument in arguments {
        match argument {
            Argument::Normal(arg) => {
                let parsed =
                    parse_function(&arg.replace(' ', TEMPORARY_REPLACE_CHAR))?;
                for arg in parsed.split(TEMPORARY_REPLACE_CHAR) {
                    parsed_arguments.push(arg.to_string());
                }
            }
            Argument::Ruled { rules, value } => {
                if parse_rules(
                    rules,
                    java_arch,
                    quick_play(quick_play_type),
                    true,
                ) {
                    match value {
                        ArgumentValue::Single(arg) => {
                            parsed_arguments.push(parse_function(
                                &arg.replace(' ', TEMPORARY_REPLACE_CHAR),
                            )?);
                        }
                        ArgumentValue::Many(args) => {
                            for arg in args {
                                parsed_arguments.push(parse_function(
                                    &arg.replace(' ', TEMPORARY_REPLACE_CHAR),
                                )?);
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launcher::quick_play_version::QuickPlaySingleplayerVersion;

    #[test]
    fn minecraft_arguments_carry_the_given_credentials() {
        let dir = tempfile::tempdir().unwrap();
        let uuid = Uuid::new_v4();

        let arguments = get_minecraft_arguments(
            None,
            Some(
                "--username ${auth_player_name} --uuid ${auth_uuid} --accessToken ${auth_access_token}",
            ),
            "token",
            "Steve",
            uuid,
            "1.21.1",
            "17",
            dir.path(),
            dir.path(),
            &VersionType::Release,
            WindowSize(854, 480),
            "x86_64",
            &QuickPlayType::None,
            QuickPlayVersion {
                server: QuickPlayServerVersion::Builtin,
                singleplayer: QuickPlaySingleplayerVersion::Builtin,
            },
        )
        .unwrap();

        assert_eq!(
            arguments,
            [
                "--username",
                "Steve",
                "--uuid",
                &uuid.simple().to_string(),
                "--accessToken",
                "token",
            ]
        );
    }

    #[test]
    fn module_path_arguments_are_preserved() -> crate::Result<()> {
        // NeoForge passes `-p ${library_directory}/...` as separate arguments.
        // `-p` must keep its resolved value, otherwise Java fails at startup
        // with "-p requires module path specification".
        let natives = tempfile::tempdir()?;
        let libraries = tempfile::tempdir()?;
        let libraries_path = canonicalize(libraries.path())?
            .to_string_lossy()
            .to_string();

        let arguments = vec![
            Argument::Normal("-p".to_string()),
            Argument::Normal("${library_directory}/lib.jar".to_string()),
            Argument::Normal(
                "-DlibraryDirectory=${library_directory}".to_string(),
            ),
            Argument::Normal("-cp".to_string()),
            Argument::Normal("${classpath}".to_string()),
        ];

        let parsed = get_jvm_arguments(
            Some(&arguments),
            natives.path(),
            libraries.path(),
            "1.21.1",
            MemorySettings { maximum: 4096 },
            Vec::new(),
            "amd64",
            21,
            &QuickPlayType::None,
            QuickPlayVersion {
                server: QuickPlayServerVersion::Builtin,
                singleplayer: QuickPlaySingleplayerVersion::Builtin,
            },
        )?;

        assert!(parsed.iter().any(|arg| arg == "-p"));
        assert!(
            parsed
                .iter()
                .any(|arg| arg == &format!("{libraries_path}/lib.jar"))
        );
        assert!(parsed.iter().any(|arg| {
            arg == &format!("-DlibraryDirectory={libraries_path}")
        }));
        assert!(!parsed.iter().any(|arg| arg == "-cp"));
        assert!(!parsed.iter().any(|arg| arg.contains("${classpath}")));

        Ok(())
    }
}
