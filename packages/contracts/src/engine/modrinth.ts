/**
 * Modrinth's data, through the engine's cache, and loader versions. Shapes are Modrinth's API's
 * own, snake_case included, so they match what Modrinth's UI already reads.
 */
import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'

import { Manifest } from '../generated/minecraft-meta-manifest'
import { EngineError, Num } from './shared'

/**
 * How a read treats an expired entry. The default, `stale_while_revalidate_skip_offline`, serves
 * it and, offline or when the fetch fails, without an error. `must_revalidate` refreshes it first,
 * and `bypass` always fetches from Modrinth.
 */
export const CacheBehaviour = Schema.Literals([
	'stale_while_revalidate_skip_offline',
	'stale_while_revalidate',
	'must_revalidate',
	'bypass',
])
export type CacheBehaviour = typeof CacheBehaviour.Type

export const CacheValueType = Schema.Literals([
	'project',
	'project_v3',
	'version',
	'version_v3',
	'user',
	'team',
	'organization',
	'file',
	'loader_manifest',
	'minecraft_manifest',
	'categories',
	'report_types',
	'loaders',
	'game_versions',
	'donation_platforms',
	'file_hash',
	'file_update',
	'search_results',
	'search_results_v3',
	'modpack_files',
	'embedded_content_metadata',
	'project_versions',
	'shared_instance_library',
])
export type CacheValueType = typeof CacheValueType.Type

const JsonObject = Schema.Record(Schema.String, Schema.Unknown)

export const ModrinthSideType = Schema.Literals(['required', 'optional', 'unsupported', 'unknown'])
export type ModrinthSideType = typeof ModrinthSideType.Type

export const ModrinthLicense = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	url: Schema.NullOr(Schema.String),
})

export const ModrinthGalleryItem = Schema.Struct({
	url: Schema.String,
	raw_url: Schema.String,
	featured: Schema.Boolean,
	title: Schema.NullOr(Schema.String),
	description: Schema.NullOr(Schema.String),
	created: Schema.DateTimeUtc,
	ordering: Num.i64,
})

export const ModrinthDonationLink = Schema.Struct({
	id: Schema.String,
	platform: Schema.String,
	url: Schema.String,
})

export const ModrinthProject = Schema.Struct({
	id: Schema.String,
	slug: Schema.NullOr(Schema.String),
	project_type: Schema.String,
	team: Schema.String,
	organization: Schema.NullOr(Schema.String),
	title: Schema.String,
	description: Schema.String,
	body: Schema.String,
	published: Schema.DateTimeUtc,
	updated: Schema.DateTimeUtc,
	approved: Schema.NullOr(Schema.DateTimeUtc),
	status: Schema.String,
	license: ModrinthLicense,
	client_side: ModrinthSideType,
	server_side: ModrinthSideType,
	downloads: Num.u32,
	followers: Num.u32,
	categories: Schema.Array(Schema.String),
	additional_categories: Schema.Array(Schema.String),
	game_versions: Schema.Array(Schema.String),
	loaders: Schema.Array(Schema.String),
	versions: Schema.Array(Schema.String),
	icon_url: Schema.NullOr(Schema.String),
	raw_icon_url: Schema.NullOr(Schema.String),
	issues_url: Schema.NullOr(Schema.String),
	source_url: Schema.NullOr(Schema.String),
	wiki_url: Schema.NullOr(Schema.String),
	discord_url: Schema.NullOr(Schema.String),
	donation_urls: Schema.NullOr(Schema.Array(ModrinthDonationLink)),
	gallery: Schema.Array(ModrinthGalleryItem),
	color: Schema.NullOr(Num.u32),
})
export type ModrinthProject = typeof ModrinthProject.Type

/** Modrinth's v3 project, kept as Modrinth sends it: Modrinth's UI types the rest. */
export const ModrinthProjectV3 = Schema.StructWithRest(
	Schema.Struct({ id: Schema.String, slug: Schema.NullOr(Schema.String) }),
	[JsonObject],
)
export type ModrinthProjectV3 = typeof ModrinthProjectV3.Type

export const ModrinthFileType = Schema.Literals([
	'required-resource-pack',
	'optional-resource-pack',
	'sources-jar',
	'dev-jar',
	'javadoc-jar',
	'signature',
	'unknown',
])

export const ModrinthVersionFile = Schema.Struct({
	hashes: Schema.Record(Schema.String, Schema.String),
	url: Schema.String,
	filename: Schema.String,
	primary: Schema.Boolean,
	size: Num.u32,
	file_type: Schema.NullOr(ModrinthFileType),
})

export const ModrinthDependencyType = Schema.Literals([
	'required',
	'optional',
	'incompatible',
	'embedded',
])

export const ModrinthDependency = Schema.Struct({
	version_id: Schema.NullOr(Schema.String),
	project_id: Schema.NullOr(Schema.String),
	file_name: Schema.NullOr(Schema.String),
	dependency_type: ModrinthDependencyType,
})

export const ModrinthVersion = Schema.Struct({
	id: Schema.String,
	project_id: Schema.String,
	author_id: Schema.String,
	featured: Schema.Boolean,
	name: Schema.String,
	version_number: Schema.String,
	changelog: Schema.NullOr(Schema.String),
	changelog_url: Schema.NullOr(Schema.String),
	date_published: Schema.DateTimeUtc,
	downloads: Num.u32,
	version_type: Schema.String,
	files: Schema.Array(ModrinthVersionFile),
	dependencies: Schema.Array(ModrinthDependency),
	game_versions: Schema.Array(Schema.String),
	loaders: Schema.Array(Schema.String),
})
export type ModrinthVersion = typeof ModrinthVersion.Type

export const ModrinthUser = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
	avatar_url: Schema.NullOr(Schema.String),
	bio: Schema.NullOr(Schema.String),
	created: Schema.DateTimeUtc,
	role: Schema.String,
	badges: Num.u32,
})
export type ModrinthUser = typeof ModrinthUser.Type

export const ModrinthTeamMember = Schema.Struct({
	team_id: Schema.String,
	user: ModrinthUser,
	is_owner: Schema.Boolean,
	role: Schema.String,
	ordering: Num.i64,
})
export type ModrinthTeamMember = typeof ModrinthTeamMember.Type

export const ModrinthOrganization = Schema.Struct({
	id: Schema.String,
	slug: Schema.String,
	name: Schema.String,
	team_id: Schema.String,
	description: Schema.String,
	icon_url: Schema.NullOr(Schema.String),
	color: Schema.NullOr(Num.u32),
	members: Schema.Array(ModrinthTeamMember),
})
export type ModrinthOrganization = typeof ModrinthOrganization.Type

export const ModrinthSearchEntry = Schema.Struct({
	project_id: Schema.String,
	project_type: Schema.String,
	slug: Schema.NullOr(Schema.String),
	author: Schema.String,
	title: Schema.String,
	description: Schema.String,
	categories: Schema.Array(Schema.String),
	display_categories: Schema.Array(Schema.String),
	versions: Schema.Array(Schema.String),
	downloads: Num.i32,
	follows: Num.i32,
	icon_url: Schema.String,
	date_created: Schema.DateTimeUtc,
	date_modified: Schema.DateTimeUtc,
	latest_version: Schema.String,
	license: Schema.String,
	client_side: Schema.String,
	server_side: Schema.String,
	gallery: Schema.Array(Schema.String),
	featured_gallery: Schema.NullOr(Schema.String),
	color: Schema.NullOr(Num.u32),
})

export const ModrinthSearchResults = Schema.Struct({
	/** The search's query string. */
	search: Schema.String,
	result: Schema.Struct({
		hits: Schema.Array(ModrinthSearchEntry),
		offset: Num.u32,
		limit: Num.u32,
		total_hits: Num.u32,
	}),
})
export type ModrinthSearchResults = typeof ModrinthSearchResults.Type

export const ModrinthSearchResultsV3 = Schema.Struct({
	search: Schema.String,
	result: Schema.Struct({
		/** Modrinth's v3 hits, as Modrinth sends them. */
		hits: Schema.Array(JsonObject),
		page: Num.u32,
		hits_per_page: Num.u32,
		total_hits: Num.u32,
	}),
})
export type ModrinthSearchResultsV3 = typeof ModrinthSearchResultsV3.Type

export const CategoryTag = Schema.Struct({
	name: Schema.String,
	project_type: Schema.String,
	header: Schema.String,
	icon: Schema.String,
})
export type CategoryTag = typeof CategoryTag.Type

export const LoaderTag = Schema.Struct({
	name: Schema.String,
	icon: Schema.String,
	supported_project_types: Schema.Array(Schema.String),
})
export type LoaderTag = typeof LoaderTag.Type

export const GameVersionTag = Schema.Struct({
	version: Schema.String,
	version_type: Schema.String,
	date: Schema.String,
	major: Schema.Boolean,
})
export type GameVersionTag = typeof GameVersionTag.Type

/** One cached read: `id` may be a slug. */
const CacheKey = { id: Schema.String, cacheBehaviour: Schema.optionalKey(CacheBehaviour) }
/** The many-id reads. */
const CacheKeys = {
	ids: Schema.Array(Schema.String),
	cacheBehaviour: Schema.optionalKey(CacheBehaviour),
}
/** A search, by its query string. */
const CacheSearch = { search: Schema.String, cacheBehaviour: Schema.optionalKey(CacheBehaviour) }

const read = <S extends Schema.Top>(success: S) => ({
	payload: CacheKey,
	success: Schema.NullOr(success),
	error: EngineError,
})
const readMany = <S extends Schema.Top>(success: S) => ({
	payload: CacheKeys,
	success: Schema.Array(success),
	error: EngineError,
})

export const ModrinthRpcs = RpcGroup.make(
	/** `null` when Modrinth has no such project. */
	Rpc.make('GetCachedProject', read(ModrinthProject)),
	Rpc.make('GetCachedProjects', readMany(ModrinthProject)),
	/** The project's versions, without changelogs. */
	Rpc.make('GetCachedProjectVersions', read(Schema.Array(ModrinthVersion))),
	Rpc.make('GetCachedProjectV3', read(ModrinthProjectV3)),
	Rpc.make('GetCachedProjectsV3', readMany(ModrinthProjectV3)),
	Rpc.make('GetCachedVersion', read(ModrinthVersion)),
	Rpc.make('GetCachedVersions', readMany(ModrinthVersion)),
	Rpc.make('GetCachedUser', read(ModrinthUser)),
	Rpc.make('GetCachedUsers', readMany(ModrinthUser)),
	Rpc.make('GetCachedTeam', read(Schema.Array(ModrinthTeamMember))),
	Rpc.make('GetCachedOrganization', read(ModrinthOrganization)),
	Rpc.make('GetCachedSearchResults', {
		payload: CacheSearch,
		success: Schema.NullOr(ModrinthSearchResults),
		error: EngineError,
	}),
	Rpc.make('GetCachedSearchResultsV3', {
		payload: CacheSearch,
		success: Schema.NullOr(ModrinthSearchResultsV3),
		error: EngineError,
	}),
	/** Drops every cached entry of these types. */
	Rpc.make('PurgeCache', { payload: { types: Schema.Array(CacheValueType) }, error: EngineError }),
	Rpc.make('GetCategoryTags', { success: Schema.Array(CategoryTag), error: EngineError }),
	Rpc.make('GetLoaderTags', { success: Schema.Array(LoaderTag), error: EngineError }),
	Rpc.make('GetGameVersionTags', { success: Schema.Array(GameVersionTag), error: EngineError }),
	/** The versions of a mod loader for each game version. */
	Rpc.make('GetLoaderManifest', {
		payload: { loader: Schema.String },
		success: Manifest,
		error: EngineError,
	}),
)
