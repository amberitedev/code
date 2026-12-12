/**
 * Modrinth's API, as much of it as Amberite uses, as an Effect `HttpApi`. Started from
 * `@effect/openapi-generator` on https://api.modrinth.com/openapi/v2.json, then trimmed to the
 * calls the engine and the screens make, with our names and dates. Field names stay Modrinth's.
 *
 * `modrinth.live.test.ts` checks every success schema against the live spec, so a change on
 * Modrinth's side that these schemas cannot read fails the test.
 */
import { Schema } from 'effect'
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

// ---------------------------------------------------------------------------------------- errors

export class ProjectNotFound extends Schema.TaggedError<ProjectNotFound>()('ProjectNotFound', {}) {}

export class VersionNotFound extends Schema.TaggedError<VersionNotFound>()('VersionNotFound', {}) {}

/** No file on Modrinth has this hash. */
export class HashNotFound extends Schema.TaggedError<HashNotFound>()('HashNotFound', {}) {}

// Modrinth answers a missing id with an empty 404, not the `ApiError` its spec describes.
const projectNotFound = ProjectNotFound.pipe(
	HttpApiSchema.status(404),
	HttpApiSchema.asNoContent({ decode: () => new ProjectNotFound() }),
)
const versionNotFound = VersionNotFound.pipe(
	HttpApiSchema.status(404),
	HttpApiSchema.asNoContent({ decode: () => new VersionNotFound() }),
)
const hashNotFound = HashNotFound.pipe(
	HttpApiSchema.status(404),
	HttpApiSchema.asNoContent({ decode: () => new HashNotFound() }),
)

// ---------------------------------------------------------------------------------------- shared

const DateTime = Schema.DateTimeUtcFromString

export const SideSupport = Schema.Literals(['required', 'optional', 'unsupported', 'unknown'])

export const VersionType = Schema.Literals(['release', 'beta', 'alpha'])

export const HashAlgorithm = Schema.Literals(['sha1', 'sha512'])

/** Modrinth's list parameters (`ids`, `loaders`, ...) are JSON arrays inside the query string. */
const JsonList = Schema.fromJsonString(Schema.Array(Schema.String))

// -------------------------------------------------------------------------------------- projects

export const ProjectStatus = Schema.Literals([
	'approved',
	'rejected',
	'draft',
	'unlisted',
	'processing',
	'withheld',
	'private',
	'unknown',
])

export const GalleryImage = Schema.Struct({
	url: Schema.String,
	raw_url: Schema.String,
	featured: Schema.Boolean,
	title: Schema.optionalKey(Schema.NullOr(Schema.String)),
	description: Schema.optionalKey(Schema.NullOr(Schema.String)),
	created: DateTime,
	ordering: Schema.Int,
})

export const License = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	url: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export const DonationLink = Schema.Struct({
	id: Schema.String,
	platform: Schema.String,
	url: Schema.String,
})

export const Project = Schema.Struct({
	id: Schema.String,
	slug: Schema.optionalKey(Schema.NullOr(Schema.String)),
	project_type: Schema.String,
	team: Schema.String,
	organization: Schema.optionalKey(Schema.NullOr(Schema.String)),
	title: Schema.String,
	description: Schema.String,
	body: Schema.String,
	icon_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
	color: Schema.optionalKey(Schema.NullOr(Schema.Int)),
	status: ProjectStatus,
	client_side: SideSupport,
	server_side: SideSupport,
	categories: Schema.Array(Schema.String),
	additional_categories: Schema.Array(Schema.String),
	loaders: Schema.Array(Schema.String),
	game_versions: Schema.Array(Schema.String),
	versions: Schema.Array(Schema.String),
	downloads: Schema.Int,
	followers: Schema.Int,
	license: License,
	gallery: Schema.Array(GalleryImage),
	donation_urls: Schema.optionalKey(Schema.NullOr(Schema.Array(DonationLink))),
	issues_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
	source_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
	wiki_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
	discord_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
	published: DateTime,
	updated: DateTime,
	approved: Schema.optionalKey(Schema.NullOr(DateTime)),
})
export type Project = typeof Project.Type

// -------------------------------------------------------------------------------------- versions

export const DependencyType = Schema.Literals(['required', 'optional', 'incompatible', 'embedded'])

export const Dependency = Schema.Struct({
	dependency_type: DependencyType,
	project_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
	version_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
	file_name: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export const VersionFile = Schema.Struct({
	url: Schema.String,
	filename: Schema.String,
	primary: Schema.Boolean,
	size: Schema.Int,
	hashes: Schema.Record(Schema.String, Schema.String),
	file_type: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export const VersionStatus = Schema.Literals([
	'listed',
	'archived',
	'draft',
	'unlisted',
	'scheduled',
	'unknown',
])

export const Version = Schema.Struct({
	id: Schema.String,
	project_id: Schema.String,
	author_id: Schema.String,
	name: Schema.String,
	version_number: Schema.String,
	version_type: VersionType,
	status: VersionStatus,
	featured: Schema.Boolean,
	changelog: Schema.optionalKey(Schema.NullOr(Schema.String)),
	date_published: DateTime,
	downloads: Schema.Int,
	loaders: Schema.Array(Schema.String),
	game_versions: Schema.Array(Schema.String),
	dependencies: Schema.Array(Dependency),
	files: Schema.Array(VersionFile),
})
export type Version = typeof Version.Type

// ---------------------------------------------------------------------------------------- search

/** One project in search results. Search sends its own, flatter shape, not a `Project`. */
export const SearchHit = Schema.Struct({
	project_id: Schema.String,
	slug: Schema.optionalKey(Schema.NullOr(Schema.String)),
	project_type: Schema.String,
	title: Schema.String,
	description: Schema.String,
	author: Schema.String,
	icon_url: Schema.String,
	color: Schema.optionalKey(Schema.NullOr(Schema.Int)),
	categories: Schema.Array(Schema.String),
	display_categories: Schema.Array(Schema.String),
	versions: Schema.Array(Schema.String),
	latest_version: Schema.String,
	client_side: Schema.String,
	server_side: Schema.String,
	downloads: Schema.Int,
	follows: Schema.Int,
	license: Schema.String,
	gallery: Schema.Array(Schema.String),
	featured_gallery: Schema.optionalKey(Schema.NullOr(Schema.String)),
	// The spec types these as plain strings, so the test cannot hold Modrinth to a date.
	date_created: Schema.String,
	date_modified: Schema.String,
})

export const SearchResults = Schema.Struct({
	hits: Schema.Array(SearchHit),
	offset: Schema.Int,
	limit: Schema.Int,
	total_hits: Schema.Int,
})

export const SearchIndex = Schema.Literals([
	'relevance',
	'downloads',
	'follows',
	'newest',
	'updated',
])

// ----------------------------------------------------------------------------------------- users

export const UserRole = Schema.Literals(['developer', 'moderator', 'admin'])

export const User = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
	avatar_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
	bio: Schema.optionalKey(Schema.NullOr(Schema.String)),
	role: UserRole,
	created: DateTime,
})

export const TeamMember = Schema.Struct({
	team_id: Schema.String,
	user: User,
	role: Schema.String,
	accepted: Schema.Boolean,
	ordering: Schema.Int,
})

// ------------------------------------------------------------------------------------------ tags

export const Category = Schema.Struct({
	name: Schema.String,
	project_type: Schema.String,
	header: Schema.String,
	icon: Schema.String,
})

export const Loader = Schema.Struct({
	name: Schema.String,
	icon: Schema.String,
	supported_project_types: Schema.Array(Schema.String),
})

export const GameVersion = Schema.Struct({
	version: Schema.String,
	version_type: Schema.String,
	date: DateTime,
	major: Schema.Boolean,
})

// -------------------------------------------------------------------------------------- the API

const Projects = HttpApiGroup.make('projects')
	.add(
		HttpApiEndpoint.get('getProject', '/v2/project/:id', {
			params: { id: Schema.String },
			success: Project,
			error: projectNotFound,
		}),
	)
	.add(
		HttpApiEndpoint.get('getProjects', '/v2/projects', {
			query: { ids: JsonList },
			success: Schema.Array(Project),
		}),
	)
	.add(
		HttpApiEndpoint.get('getProjectVersions', '/v2/project/:id/version', {
			params: { id: Schema.String },
			query: {
				loaders: Schema.optionalKey(JsonList),
				game_versions: Schema.optionalKey(JsonList),
				include_changelog: Schema.optionalKey(Schema.Boolean),
			},
			success: Schema.Array(Version),
			error: projectNotFound,
		}),
	)
	.add(
		HttpApiEndpoint.get('search', '/v2/search', {
			query: {
				query: Schema.optionalKey(Schema.String),
				facets: Schema.optionalKey(
					Schema.fromJsonString(Schema.Array(Schema.Array(Schema.String))),
				),
				index: Schema.optionalKey(SearchIndex),
				offset: Schema.optionalKey(Schema.Int),
				limit: Schema.optionalKey(Schema.Int),
			},
			success: SearchResults,
		}),
	)

const HashLookup = {
	hashes: Schema.Array(Schema.String),
	algorithm: HashAlgorithm,
}

const Versions = HttpApiGroup.make('versions')
	.add(
		HttpApiEndpoint.get('getVersion', '/v2/version/:id', {
			params: { id: Schema.String },
			success: Version,
			error: versionNotFound,
		}),
	)
	.add(
		HttpApiEndpoint.get('getVersions', '/v2/versions', {
			query: { ids: JsonList, include_changelog: Schema.optionalKey(Schema.Boolean) },
			success: Schema.Array(Version),
		}),
	)
	.add(
		HttpApiEndpoint.get('getVersionFromHash', '/v2/version_file/:hash', {
			params: { hash: Schema.String },
			query: { algorithm: HashAlgorithm },
			success: Version,
			error: hashNotFound,
		}),
	)
	// Each known hash maps to its version. Unknown hashes are left out.
	.add(
		HttpApiEndpoint.post('getVersionsFromHashes', '/v2/version_files', {
			payload: Schema.Struct(HashLookup),
			success: Schema.Record(Schema.String, Version),
		}),
	)
	// Each known hash maps to the newest versions that match the filters.
	.add(
		HttpApiEndpoint.post('getLatestVersionsFromHashes', '/v2/version_files/update_many', {
			payload: Schema.Struct({
				...HashLookup,
				loaders: Schema.optionalKey(Schema.Array(Schema.String)),
				game_versions: Schema.optionalKey(Schema.Array(Schema.String)),
				version_types: Schema.optionalKey(Schema.Array(VersionType)),
			}),
			success: Schema.Record(Schema.String, Schema.Array(Version)),
		}),
	)

const Users = HttpApiGroup.make('users')
	.add(
		HttpApiEndpoint.get('getUsers', '/v2/users', {
			query: { ids: JsonList },
			success: Schema.Array(User),
		}),
	)
	// One list of members per team id, in no particular order.
	.add(
		HttpApiEndpoint.get('getTeams', '/v2/teams', {
			query: { ids: JsonList },
			success: Schema.Array(Schema.Array(TeamMember)),
		}),
	)

const Tags = HttpApiGroup.make('tags')
	.add(
		HttpApiEndpoint.get('getCategories', '/v2/tag/category', {
			success: Schema.Array(Category),
		}),
	)
	.add(HttpApiEndpoint.get('getLoaders', '/v2/tag/loader', { success: Schema.Array(Loader) }))
	.add(
		HttpApiEndpoint.get('getGameVersions', '/v2/tag/game_version', {
			success: Schema.Array(GameVersion),
		}),
	)

export class ModrinthApi extends HttpApi.make('modrinth')
	.add(Projects)
	.add(Versions)
	.add(Users)
	.add(Tags) {}
