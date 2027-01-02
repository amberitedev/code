use copal_install::meta::fabriclike;
use rsfx::import;
use rsfx::rpc::{RpcContext, RpcServerBuilder};

use super::engine_rpcs::GetLoaderManifest;
use super::{EngineError, EngineRpcs, Handlers, failed, unary};
use crate::saved::Freshness;
use ::instances::ModLoader;

import!({ GameVersion, LoaderVersion, Manifest, VersionGroup } from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    unary!(builder, rpc, [get_loader_manifest])
}

impl Handlers {
    async fn get_loader_manifest(
        &self,
        GetLoaderManifest { loader }: GetLoaderManifest,
        call: RpcContext,
    ) -> Result<Manifest, EngineError> {
        self.host(&call).await?;
        let manifest = self
            .engine
            .games
            .versions
            .loader(
                ModLoader::from_string(&loader).as_meta_str(),
                Freshness::Any,
            )
            .await
            .map_err(failed)?;
        Ok(to_manifest(manifest))
    }
}

fn to_manifest(manifest: fabriclike::Manifest) -> Manifest {
    let version_groups: Vec<_> = manifest
        .version_groups
        .into_iter()
        .map(|group| VersionGroup {
            id: group.id,
            loaders: to_loaders(group.loaders),
        })
        .collect();
    Manifest {
        game_versions: manifest
            .game_versions
            .into_iter()
            .map(|version| GameVersion {
                id: version.id,
                stable: version.stable,
                version_group: version.version_group,
                loaders: to_loaders(version.loaders),
            })
            .collect(),
        version_groups: (!version_groups.is_empty()).then_some(version_groups),
    }
}

fn to_loaders(loaders: Vec<fabriclike::LoaderVersion>) -> Vec<LoaderVersion> {
    loaders
        .into_iter()
        .map(|loader| LoaderVersion {
            id: loader.id,
            url: loader.url.into(),
            stable: loader.stable,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keeps(json: &str) {
        let manifest: fabriclike::Manifest =
            serde_json::from_str(json).unwrap();
        assert_eq!(serde_json::to_string(&manifest).unwrap(), json);
        assert_eq!(
            serde_json::to_string(&to_manifest(manifest)).unwrap(),
            json
        );
    }

    #[test]
    fn a_manifest_reaches_the_app_as_the_json_modrinth_sends() {
        keeps(
            r#"{"gameVersions":[{"id":"1.20.1","stable":true,"loaders":[{"id":"47.2.0","url":"https://launcher-meta.modrinth.com/forge/v0/versions/47.2.0.json","stable":false}]}]}"#,
        );
        keeps(
            r#"{"gameVersions":[{"id":"1.21","stable":true,"versionGroup":"all","loaders":[]}],"versionGroups":[{"id":"all","loaders":[{"id":"0.16.0","url":"https://launcher-meta.modrinth.com/fabric/v0/versions/0.16.0.json","stable":true}]}]}"#,
        );
    }
}
