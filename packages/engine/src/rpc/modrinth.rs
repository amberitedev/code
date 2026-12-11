use rsfx::import;
use rsfx::rpc::{Rpc, RpcContext, RpcServerBuilder};

use super::engine_rpcs::{
    GetCachedOrganization, GetCachedProject, GetCachedProjectV3,
    GetCachedProjectVersions, GetCachedProjects, GetCachedProjectsV3,
    GetCachedSearchResults, GetCachedSearchResultsV3, GetCachedTeam,
    GetCachedUser, GetCachedUsers, GetCachedVersion, GetCachedVersions,
    GetCategoryTags, GetGameVersionTags, GetLoaderManifest, GetLoaderTags,
    PurgeCache,
};
use super::shared::{from_wire, modrinth, to_wire};
use super::{EngineError, EngineRpcs, Handlers, failed, unary};
use crate::{cache, metadata, state::CacheBehaviour, tags};

import!({
    CacheBehaviour as Behaviour, CategoryTag, GameVersionTag, LoaderTag, Manifest,
    ModrinthProject, ModrinthProjectV3, ModrinthUser, ModrinthVersion,
} from "@amberite/contracts/engine");

pub(super) fn register(
    builder: RpcServerBuilder<EngineRpcs>,
    rpc: &Handlers,
) -> RpcServerBuilder<EngineRpcs> {
    unary!(
        builder,
        rpc,
        [
            get_cached_project,
            get_cached_projects,
            get_cached_project_versions,
            get_cached_project_v3,
            get_cached_projects_v3,
            get_cached_version,
            get_cached_versions,
            get_cached_user,
            get_cached_users,
            get_cached_team,
            get_cached_organization,
            get_cached_search_results,
            get_cached_search_results_v3,
            purge_cache,
            get_category_tags,
            get_loader_tags,
            get_game_version_tags,
            get_loader_manifest,
        ]
    )
}

/// One cached read by id, answered in the contract's copy of Modrinth's shape.
macro_rules! read {
    ($method:ident, $payload:ident, $read:path) => {
        async fn $method(
            &self,
            $payload {
                id,
                cache_behaviour,
            }: $payload,
            call: RpcContext,
        ) -> Result<<$payload as Rpc>::Success, EngineError> {
            self.host(&call).await?;
            let behaviour = behaviour(cache_behaviour.as_ref())?;
            let value =
                $read(&self.engine, &id, behaviour).await.map_err(failed)?;
            to_wire(&value)
        }
    };
}

/// One cached read of many ids.
macro_rules! read_many {
    ($method:ident, $payload:ident, $read:path) => {
        async fn $method(
            &self,
            $payload {
                ids,
                cache_behaviour,
            }: $payload,
            call: RpcContext,
        ) -> Result<<$payload as Rpc>::Success, EngineError> {
            self.host(&call).await?;
            let behaviour = behaviour(cache_behaviour.as_ref())?;
            let ids: Vec<&str> = ids.iter().map(String::as_str).collect();
            let values =
                $read(&self.engine, &ids, behaviour).await.map_err(failed)?;
            to_wire(&values)
        }
    };
}

impl Handlers {
    read!(get_cached_project, GetCachedProject, cache::get_project);
    read_many!(
        get_cached_projects,
        GetCachedProjects,
        cache::get_project_many
    );
    read!(
        get_cached_project_versions,
        GetCachedProjectVersions,
        cache::get_project_versions
    );
    read!(
        get_cached_project_v3,
        GetCachedProjectV3,
        cache::get_project_v3
    );
    read_many!(
        get_cached_projects_v3,
        GetCachedProjectsV3,
        cache::get_project_v3_many
    );
    read!(get_cached_version, GetCachedVersion, cache::get_version);
    read_many!(
        get_cached_versions,
        GetCachedVersions,
        cache::get_version_many
    );
    read!(get_cached_user, GetCachedUser, cache::get_user);
    read_many!(get_cached_users, GetCachedUsers, cache::get_user_many);
    read!(get_cached_team, GetCachedTeam, cache::get_team);
    read!(
        get_cached_organization,
        GetCachedOrganization,
        cache::get_organization
    );

    async fn get_cached_search_results(
        &self,
        GetCachedSearchResults {
            search,
            cache_behaviour,
        }: GetCachedSearchResults,
        call: RpcContext,
    ) -> Result<<GetCachedSearchResults as Rpc>::Success, EngineError> {
        self.host(&call).await?;
        let behaviour = behaviour(cache_behaviour.as_ref())?;
        let results =
            cache::get_search_results(&self.engine, &search, behaviour)
                .await
                .map_err(failed)?;
        to_wire(&results)
    }

    async fn get_cached_search_results_v3(
        &self,
        GetCachedSearchResultsV3 {
            search,
            cache_behaviour,
        }: GetCachedSearchResultsV3,
        call: RpcContext,
    ) -> Result<<GetCachedSearchResultsV3 as Rpc>::Success, EngineError> {
        self.host(&call).await?;
        let behaviour = behaviour(cache_behaviour.as_ref())?;
        let results =
            cache::get_search_results_v3(&self.engine, &search, behaviour)
                .await
                .map_err(failed)?;
        to_wire(&results)
    }

    async fn purge_cache(
        &self,
        PurgeCache { types }: PurgeCache,
        call: RpcContext,
    ) -> Result<(), EngineError> {
        self.host(&call).await?;
        let types: Vec<_> =
            types.iter().map(from_wire).collect::<Result<_, _>>()?;
        cache::purge_cache_types(&self.engine, &types)
            .await
            .map_err(failed)
    }

    async fn get_category_tags(
        &self,
        _: GetCategoryTags,
        call: RpcContext,
    ) -> Result<Vec<CategoryTag>, EngineError> {
        self.host(&call).await?;
        let tags = tags::get_category_tags(&self.engine)
            .await
            .map_err(failed)?;
        to_wire(&tags)
    }

    async fn get_loader_tags(
        &self,
        _: GetLoaderTags,
        call: RpcContext,
    ) -> Result<Vec<LoaderTag>, EngineError> {
        self.host(&call).await?;
        let tags = tags::get_loader_tags(&self.engine).await.map_err(failed)?;
        to_wire(&tags)
    }

    async fn get_game_version_tags(
        &self,
        _: GetGameVersionTags,
        call: RpcContext,
    ) -> Result<Vec<GameVersionTag>, EngineError> {
        self.host(&call).await?;
        let tags = tags::get_game_version_tags(&self.engine)
            .await
            .map_err(failed)?;
        to_wire(&tags)
    }

    async fn get_loader_manifest(
        &self,
        GetLoaderManifest { loader }: GetLoaderManifest,
        call: RpcContext,
    ) -> Result<Manifest, EngineError> {
        self.host(&call).await?;
        let manifest = metadata::get_loader_versions(&self.engine, &loader)
            .await
            .map_err(failed)?;
        Ok(modrinth(&manifest))
    }
}

fn behaviour(
    behaviour: Option<&Behaviour>,
) -> Result<Option<CacheBehaviour>, EngineError> {
    behaviour.map(from_wire).transpose()
}
