import { cache, type CacheBehaviour, type CacheValueType } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'

/** A cache read's query, or none when the cache's default behaviour is wanted. */
const read = (cacheBehaviour?: CacheBehaviour) => (cacheBehaviour ? { cacheBehaviour } : {})

export const get_project = (id: string, cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(cache.GetCachedProject, { params: { id }, query: read(cacheBehaviour) }),
	)

export const get_project_many = (ids: string[], cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(cache.GetCachedProjects, { body: { ids, ...read(cacheBehaviour) } }),
	)

export const get_project_v3 = (id: string, cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(cache.GetCachedProjectV3, { params: { id }, query: read(cacheBehaviour) }),
	)

export const get_project_v3_many = (ids: string[], cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(cache.GetCachedProjectsV3, { body: { ids, ...read(cacheBehaviour) } }),
	)

export const get_version = (id: string, cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(cache.GetCachedVersion, { params: { id }, query: read(cacheBehaviour) }),
	)

export const get_version_many = (ids: string[], cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(cache.GetCachedVersions, { body: { ids, ...read(cacheBehaviour) } }),
	)

export const get_user = (id: string, cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(cache.GetCachedUser, { params: { id }, query: read(cacheBehaviour) }),
	)

export const get_user_many = (ids: string[], cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) => local.call(cache.GetCachedUsers, { body: { ids, ...read(cacheBehaviour) } }))

export const get_team = (id: string, cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(cache.GetCachedTeam, { params: { id }, query: read(cacheBehaviour) }),
	)

export const get_organization = (id: string, cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(cache.GetCachedOrganization, { params: { id }, query: read(cacheBehaviour) }),
	)

export const get_search_results = (id: string, cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(cache.GetCachedSearchResults, { query: { id, ...read(cacheBehaviour) } }),
	)

export const get_search_results_v3 = (id: string, cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(cache.GetCachedSearchResultsV3, { query: { id, ...read(cacheBehaviour) } }),
	)

export const purge_cache_types = (cacheTypes: CacheValueType[]) =>
	Local.use((local) => local.call(cache.PurgeCache, { body: cacheTypes }))

/** A project's versions without their changelogs, for fast loading. Cached for 30 minutes. */
export const get_project_versions = (projectId: string, cacheBehaviour?: CacheBehaviour) =>
	Local.use((local) =>
		local.call(cache.GetCachedProjectVersions, {
			params: { id: projectId },
			query: read(cacheBehaviour),
		}),
	)
