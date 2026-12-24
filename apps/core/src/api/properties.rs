//! A server's `server.properties`.

use std::collections::BTreeMap;

use rsfx::rpc::{Failure, RpcContext, RpcServerBuilder};

use super::{Core, die, unary};
use crate::{
    CoreRpcs,
    access::activity,
    core_rpcs::{
        GetProperties, GetPropertiesError, SetProperties, SetPropertiesError,
    },
    servers::properties,
};

rsfx::import!({ Action, KnownProperties, Properties } from "@amberite/contracts/core");

pub fn register(
    builder: RpcServerBuilder<CoreRpcs>,
    core: &Core,
) -> RpcServerBuilder<CoreRpcs> {
    unary!(builder, core, [get_properties, set_properties])
}

impl Core {
    async fn get_properties(
        &self,
        GetProperties { server_id }: GetProperties,
        call: RpcContext,
    ) -> Result<Properties, Failure<GetPropertiesError>> {
        self.on_server(&call, &server_id).await?;
        let dir = self.servers.paths().server(&server_id);
        Ok(fields(properties::read(&dir).map_err(die)?))
    }

    /// Writes the known keys set and the custom ones given; a custom key set to null is removed.
    async fn set_properties(
        &self,
        SetProperties {
            server_id: id,
            known,
            custom,
        }: SetProperties,
        call: RpcContext,
    ) -> Result<Properties, Failure<SetPropertiesError>> {
        let caller = self.on_server(&call, &id).await?;
        let dir = self.servers.paths().server(&id);
        self.servers
            .set_properties(&id, &changes(&known, custom))
            .await
            .map_err(die)?;
        activity::log(&self.db, &caller, Some(&id), Action::SettingsChanged {})
            .await;
        Ok(fields(properties::read(&dir).map_err(die)?))
    }
}

/// The `server.properties` keys Modrinth Hosting names, as fields: `white-list` is `white_list`.
macro_rules! known {
    ($($field:ident),* $(,)?) => {
        fn unset() -> KnownProperties {
            KnownProperties { $($field: None,)* }
        }

        /// Sets the field for the file's `key`. False when no field is for it.
        fn set(known: &mut KnownProperties, key: &str, value: String) -> bool {
            match key.replace('-', "_").as_str() {
                $(stringify!($field) => known.$field = Some(value),)*
                _ => return false,
            }
            true
        }

        /// Each field set, under the file's key for it.
        fn entries(known: &KnownProperties) -> Vec<(String, String)> {
            let mut entries = Vec::new();
            $(
                if let Some(value) = &known.$field {
                    entries.push((stringify!($field).replace('_', "-"), value.clone()));
                }
            )*
            entries
        }
    };
}

known!(
    allow_cheats,
    allow_flight,
    difficulty,
    enforce_whitelist,
    force_gamemode,
    gamemode,
    generate_structures,
    generator_settings,
    hardcore,
    level_seed,
    level_type,
    max_players,
    max_tick_time,
    motd,
    pause_when_empty_seconds,
    player_idle_timeout,
    require_resource_pack,
    resource_pack,
    resource_pack_id,
    resource_pack_sha1,
    simulation_distance,
    spawn_protection,
    sync_chunk_writes,
    view_distance,
    white_list,
);

fn fields(file: BTreeMap<String, String>) -> Properties {
    let mut known = unset();
    let mut custom = BTreeMap::new();
    for (key, value) in file {
        if !set(&mut known, &key, value.clone()) {
            custom.insert(key, value);
        }
    }
    Properties { known, custom }
}

fn changes(
    known: &KnownProperties,
    custom: BTreeMap<String, Option<String>>,
) -> BTreeMap<String, Option<String>> {
    let mut changes: BTreeMap<String, Option<String>> = entries(known)
        .into_iter()
        .map(|(key, value)| (key, Some(value)))
        .collect();
    changes.extend(custom);
    changes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_keys_are_fields_and_the_rest_stay_as_the_file_names_them() {
        let read = fields(BTreeMap::from([
            ("max-players".to_owned(), "8".to_owned()),
            ("white-list".to_owned(), "true".to_owned()),
            ("spawn-monsters".to_owned(), "false".to_owned()),
        ]));
        assert_eq!(read.known.max_players.as_deref(), Some("8"));
        assert_eq!(read.known.white_list.as_deref(), Some("true"));
        assert_eq!(
            read.custom,
            BTreeMap::from([("spawn-monsters".to_owned(), "false".to_owned())])
        );

        let written = changes(
            &KnownProperties {
                motd: Some("hi".to_owned()),
                ..unset()
            },
            BTreeMap::from([("spawn-monsters".to_owned(), None)]),
        );
        assert_eq!(
            written,
            BTreeMap::from([
                ("motd".to_owned(), Some("hi".to_owned())),
                ("spawn-monsters".to_owned(), None),
            ])
        );
    }
}
