/**
 * Modrinth's API as far as Amberite uses it, an Effect `HttpApi` trimmed from its v2 spec (v3 for
 * calls v2 lacks). Fields are camelCase over Modrinth's snake_case wire (`Schema.encodeKeys`), and
 * `modrinth.live.test.ts` checks every success schema against the live specs.
 */
import * as Schema from 'effect/Schema'
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

/** Modrinth has no project with this id or slug. */
export class ProjectNotFound extends Schema.TaggedError<ProjectNotFound>()('ProjectNotFound', {}) {
	override get message(): string {
		return 'Modrinth has no such project.'
	}
}

/** Modrinth has no version with this id. */
export class VersionNotFound extends Schema.TaggedError<VersionNotFound>()('VersionNotFound', {}) {
	override get message(): string {
		return 'Modrinth has no such version.'
	}
}

/** Modrinth has no user with this id or username. */
export class UserNotFound extends Schema.TaggedError<UserNotFound>()('UserNotFound', {}) {
	override get message(): string {
		return 'Modrinth has no such user.'
	}
}

/** No file on Modrinth has this hash. */
export class HashNotFound extends Schema.TaggedError<HashNotFound>()('HashNotFound', {}) {
	override get message(): string {
		return 'Modrinth has no file with this hash.'
	}
}

// Modrinth answers a missing id with an empty 404, not the `ApiError` its spec describes.
const projectNotFound = ProjectNotFound.pipe(
	HttpApiSchema.status(404),
	HttpApiSchema.asNoContent({ decode: () => new ProjectNotFound() }),
)
const versionNotFound = VersionNotFound.pipe(
	HttpApiSchema.status(404),
	HttpApiSchema.asNoContent({ decode: () => new VersionNotFound() }),
)
const userNotFound = UserNotFound.pipe(
	HttpApiSchema.status(404),
	HttpApiSchema.asNoContent({ decode: () => new UserNotFound() }),
)
const hashNotFound = HashNotFound.pipe(
	HttpApiSchema.status(404),
	HttpApiSchema.asNoContent({ decode: () => new HashNotFound() }),
)

const DateTime = Schema.DateTimeUtcFromString

export const SideSupport = Schema.Literals(['required', 'optional', 'unsupported', 'unknown'])

export const VersionType = Schema.Literals(['release', 'beta', 'alpha'])

export const HashAlgorithm = Schema.Literals(['sha1', 'sha512'])

/** Modrinth's list parameters (`ids`, `loaders`, ...) are JSON arrays inside the query string. */
const JsonList = Schema.fromJsonString(Schema.Array(Schema.String))

export const ProjectStatus = Schema.Literals([
	'approved',
	'archived',
	'scheduled',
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
	rawUrl: Schema.String,
	featured: Schema.Boolean,
	title: Schema.optionalKey(Schema.NullOr(Schema.String)),
	description: Schema.optionalKey(Schema.NullOr(Schema.String)),
	created: DateTime,
	ordering: Schema.Int,
}).pipe(
	Schema.encodeKeys({
		rawUrl: 'raw_url',
	}),
)
export type GalleryImage = typeof GalleryImage.Type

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
	projectType: Schema.String,
	team: Schema.String,
	organization: Schema.optionalKey(Schema.NullOr(Schema.String)),
	title: Schema.String,
	description: Schema.String,
	body: Schema.String,
	iconUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
	rawIconUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
	color: Schema.optionalKey(Schema.NullOr(Schema.Int)),
	status: ProjectStatus,
	clientSide: SideSupport,
	serverSide: SideSupport,
	categories: Schema.Array(Schema.String),
	additionalCategories: Schema.Array(Schema.String),
	loaders: Schema.Array(Schema.String),
	gameVersions: Schema.Array(Schema.String),
	versions: Schema.Array(Schema.String),
	downloads: Schema.Int,
	followers: Schema.Int,
	license: License,
	gallery: Schema.Array(GalleryImage),
	donationUrls: Schema.optionalKey(Schema.NullOr(Schema.Array(DonationLink))),
	issuesUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
	sourceUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
	wikiUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
	discordUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
	published: DateTime,
	updated: DateTime,
	approved: Schema.optionalKey(Schema.NullOr(DateTime)),
	queued: Schema.optionalKey(Schema.NullOr(DateTime)),
}).pipe(
	Schema.encodeKeys({
		projectType: 'project_type',
		iconUrl: 'icon_url',
		rawIconUrl: 'raw_icon_url',
		clientSide: 'client_side',
		serverSide: 'server_side',
		additionalCategories: 'additional_categories',
		gameVersions: 'game_versions',
		donationUrls: 'donation_urls',
		issuesUrl: 'issues_url',
		sourceUrl: 'source_url',
		wikiUrl: 'wiki_url',
		discordUrl: 'discord_url',
	}),
)
export type Project = typeof Project.Type

export const DependencyType = Schema.Literals(['required', 'optional', 'incompatible', 'embedded'])

export const Dependency = Schema.Struct({
	dependencyType: DependencyType,
	projectId: Schema.optionalKey(Schema.NullOr(Schema.String)),
	versionId: Schema.optionalKey(Schema.NullOr(Schema.String)),
	fileName: Schema.optionalKey(Schema.NullOr(Schema.String)),
	/** Where a bundled file comes from, when Modrinth could tell. */
	attribution: Schema.optionalKey(
		Schema.NullOr(
			Schema.Struct({
				flameProject: Schema.optionalKey(
					Schema.NullOr(
						Schema.Struct({ iconUrl: Schema.optionalKey(Schema.NullOr(Schema.String)) }).pipe(
							Schema.encodeKeys({ iconUrl: 'icon_url' }),
						),
					),
				),
				resolution: Schema.optionalKey(
					Schema.NullOr(
						Schema.Struct({ linkToWork: Schema.optionalKey(Schema.NullOr(Schema.String)) }).pipe(
							Schema.encodeKeys({ linkToWork: 'link_to_work' }),
						),
					),
				),
			}).pipe(Schema.encodeKeys({ flameProject: 'flame_project' })),
		),
	),
}).pipe(
	Schema.encodeKeys({
		dependencyType: 'dependency_type',
		projectId: 'project_id',
		versionId: 'version_id',
		fileName: 'file_name',
	}),
)
export type Dependency = typeof Dependency.Type

export const VersionFile = Schema.Struct({
	url: Schema.String,
	filename: Schema.String,
	primary: Schema.Boolean,
	size: Schema.Int,
	hashes: Schema.Record(Schema.String, Schema.String),
	fileType: Schema.optionalKey(Schema.NullOr(Schema.String)),
}).pipe(
	Schema.encodeKeys({
		fileType: 'file_type',
	}),
)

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
	projectId: Schema.String,
	authorId: Schema.String,
	name: Schema.String,
	versionNumber: Schema.String,
	versionType: VersionType,
	status: VersionStatus,
	featured: Schema.Boolean,
	changelog: Schema.optionalKey(Schema.NullOr(Schema.String)),
	datePublished: DateTime,
	downloads: Schema.Int,
	loaders: Schema.Array(Schema.String),
	gameVersions: Schema.Array(Schema.String),
	dependencies: Schema.Array(Dependency),
	files: Schema.Array(VersionFile),
	mrpackLoaders: Schema.optionalKey(Schema.Array(Schema.String)),
}).pipe(
	Schema.encodeKeys({
		projectId: 'project_id',
		authorId: 'author_id',
		mrpackLoaders: 'mrpack_loaders',
		versionNumber: 'version_number',
		versionType: 'version_type',
		datePublished: 'date_published',
		gameVersions: 'game_versions',
	}),
)
export type Version = typeof Version.Type

/** Where a version runs, which v3 says per version and v2 only per project. */
export const Environment = Schema.Literals([
	'client_and_server',
	'client_only',
	'client_only_server_optional',
	'singleplayer_only',
	'server_only',
	'server_only_client_optional',
	'dedicated_server_only',
	'client_or_server',
	'client_or_server_prefers_both',
	'unknown',
])

export const VersionV3 = Schema.Struct({
	id: Schema.String,
	files: Schema.Array(VersionFile),
	/** What a modpack's `.mrpack` runs on, which its `loaders` (just `mrpack`) do not say. */
	mrpackLoaders: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
	minecraftMod: Schema.optionalKey(
		Schema.NullOr(Schema.Struct({ environment: Schema.optionalKey(Schema.NullOr(Environment)) })),
	),
}).pipe(
	Schema.encodeKeys({
		mrpackLoaders: 'mrpack_loaders',
		minecraftMod: 'minecraft_mod',
	}),
)

/** What a server project's server runs: a Modrinth modpack's version, or vanilla Minecraft. */
export const ServerContent = Schema.Union([
	Schema.Struct({
		kind: Schema.Literal('modpack'),
		/** The modpack's project, which may be the server project itself. */
		projectId: Schema.String,
		versionId: Schema.String,
		/** What search results name the modpack, to show it without another request. */
		projectName: Schema.optionalKey(Schema.NullOr(Schema.String)),
		projectIcon: Schema.optionalKey(Schema.NullOr(Schema.String)),
	}).pipe(
		Schema.encodeKeys({
			projectId: 'project_id',
			versionId: 'version_id',
			projectName: 'project_name',
			projectIcon: 'project_icon',
		}),
	),
	Schema.Struct({
		kind: Schema.Literal('vanilla'),
		supportedGameVersions: Schema.Array(Schema.String),
		recommendedGameVersion: Schema.optionalKey(Schema.NullOr(Schema.String)),
	}).pipe(
		Schema.encodeKeys({
			supportedGameVersions: 'supported_game_versions',
			recommendedGameVersion: 'recommended_game_version',
		}),
	),
])
export type ServerContent = typeof ServerContent.Type

/** Present when the server answered Modrinth's last ping. */
const ServerPingData = Schema.optionalKey(
	Schema.NullOr(
		Schema.Struct({
			data: Schema.optionalKey(
				Schema.NullOr(
					Schema.Struct({ playersOnline: Schema.optionalKey(Schema.Int) }).pipe(
						Schema.encodeKeys({ playersOnline: 'players_online' }),
					),
				),
			),
		}),
	),
)

/** A project as v3 has it, trimmed to what v2 lacks: a Java server project, and where it runs. */
export const ProjectV3 = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	iconUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
	projectTypes: Schema.optionalKey(Schema.Array(Schema.String)),
	environment: Schema.optionalKey(Schema.Array(Schema.String)),
	mrpackLoaders: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.String))),
	/** Named links, such as `site` and `store`, which v2 has no field for. */
	linkUrls: Schema.optionalKey(
		Schema.Record(Schema.String, Schema.NullOr(Schema.Struct({ url: Schema.String }))),
	),
	status: Schema.optionalKey(Schema.String),
	minecraftServer: Schema.optionalKey(
		Schema.NullOr(
			Schema.Struct({
				region: Schema.optionalKey(Schema.NullOr(Schema.String)),
				languages: Schema.optionalKey(Schema.Array(Schema.String)),
			}),
		),
	),
	minecraftJavaServer: Schema.optionalKey(
		Schema.NullOr(
			Schema.Struct({
				address: Schema.String,
				content: ServerContent,
				verifiedPlays2w: Schema.optionalKey(Schema.Int),
				ping: ServerPingData,
			}).pipe(Schema.encodeKeys({ verifiedPlays2w: 'verified_plays_2w' })),
		),
	),
}).pipe(
	Schema.encodeKeys({
		iconUrl: 'icon_url',
		projectTypes: 'project_types',
		mrpackLoaders: 'mrpack_loaders',
		linkUrls: 'link_urls',
		minecraftJavaServer: 'minecraft_java_server',
		minecraftServer: 'minecraft_server',
	}),
)
export type ProjectV3 = typeof ProjectV3.Type

/**
 * One project in v3 search results, which covers servers as well as the other types. Only the
 * fields Browse uses; `minecraft_java_server` is set on servers alone.
 */
export const SearchHit = Schema.Struct({
	projectId: Schema.String,
	slug: Schema.optionalKey(Schema.NullOr(Schema.String)),
	projectTypes: Schema.Array(Schema.String),
	title: Schema.String,
	description: Schema.String,
	author: Schema.String,
	authorId: Schema.optionalKey(Schema.NullOr(Schema.String)),
	/** The organization's name, when it owns the project; shown in place of the author. */
	organization: Schema.optionalKey(Schema.NullOr(Schema.String)),
	organizationId: Schema.optionalKey(Schema.NullOr(Schema.String)),
	iconUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
	color: Schema.optionalKey(Schema.NullOr(Schema.Int)),
	categories: Schema.Array(Schema.String),
	displayCategories: Schema.Array(Schema.String),
	loaders: Schema.Array(Schema.String),
	projectLoaderFields: Schema.optionalKey(
		Schema.Struct({
			gameVersions: Schema.optionalKey(Schema.Array(Schema.String)),
			mrpackLoaders: Schema.optionalKey(Schema.Array(Schema.String)),
			environment: Schema.optionalKey(Schema.Array(Schema.String)),
		}).pipe(
			Schema.encodeKeys({
				gameVersions: 'game_versions',
				mrpackLoaders: 'mrpack_loaders',
			}),
		),
	),
	versionId: Schema.optionalKey(Schema.String),
	downloads: Schema.Int,
	follows: Schema.Int,
	featuredGallery: Schema.optionalKey(Schema.NullOr(Schema.String)),
	dateCreated: Schema.String,
	dateModified: Schema.String,
	minecraftServer: Schema.optionalKey(
		Schema.NullOr(Schema.Struct({ region: Schema.optionalKey(Schema.NullOr(Schema.String)) })),
	),
	minecraftJavaServer: Schema.optionalKey(
		Schema.NullOr(
			Schema.Struct({
				address: Schema.optionalKey(Schema.NullOr(Schema.String)),
				content: Schema.optionalKey(Schema.NullOr(ServerContent)),
				verifiedPlays2w: Schema.optionalKey(Schema.Int),
				ping: ServerPingData,
			}).pipe(Schema.encodeKeys({ verifiedPlays2w: 'verified_plays_2w' })),
		),
	),
}).pipe(
	Schema.encodeKeys({
		projectId: 'project_id',
		projectTypes: 'project_types',
		title: 'name',
		description: 'summary',
		authorId: 'author_id',
		organizationId: 'organization_id',
		iconUrl: 'icon_url',
		displayCategories: 'display_categories',
		projectLoaderFields: 'project_loader_fields',
		versionId: 'version_id',
		featuredGallery: 'featured_gallery',
		dateCreated: 'date_created',
		dateModified: 'date_modified',
		minecraftServer: 'minecraft_server',
		minecraftJavaServer: 'minecraft_java_server',
	}),
)
export type SearchHit = typeof SearchHit.Type

export const SearchResults = Schema.Struct({
	hits: Schema.Array(SearchHit),
	hitsPerPage: Schema.Int,
	totalHits: Schema.Int,
}).pipe(
	Schema.encodeKeys({
		hitsPerPage: 'hits_per_page',
		totalHits: 'total_hits',
	}),
)
export type SearchResults = typeof SearchResults.Type

export const SearchIndex = Schema.Literals([
	'relevance',
	'downloads',
	'follows',
	'newest',
	'updated',
	// Servers sort by these.
	'minecraft_java_server.verified_plays_2w',
	'minecraft_java_server.ping.data.players_online',
	'date_created',
	'date_modified',
])

export const UserRole = Schema.Literals(['developer', 'moderator', 'admin'])

export const User = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
	avatarUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
	bio: Schema.optionalKey(Schema.NullOr(Schema.String)),
	role: UserRole,
	created: DateTime,
	/** The badge bits the user was given by hand. */
	badges: Schema.optionalKey(Schema.Int),
}).pipe(
	Schema.encodeKeys({
		avatarUrl: 'avatar_url',
	}),
)
export type User = typeof User.Type

export const Collection = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	description: Schema.optionalKey(Schema.NullOr(Schema.String)),
	iconUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
	status: Schema.String,
	created: DateTime,
	updated: DateTime,
	projects: Schema.Array(Schema.String),
}).pipe(
	Schema.encodeKeys({
		iconUrl: 'icon_url',
	}),
)
export type Collection = typeof Collection.Type

export const TeamMember = Schema.Struct({
	teamId: Schema.String,
	user: User,
	role: Schema.String,
	accepted: Schema.Boolean,
	ordering: Schema.Int,
	isOwner: Schema.optionalKey(Schema.Boolean),
}).pipe(
	Schema.encodeKeys({
		teamId: 'team_id',
		isOwner: 'is_owner',
	}),
)
export type TeamMember = typeof TeamMember.Type

export const Organization = Schema.Struct({
	id: Schema.String,
	slug: Schema.String,
	name: Schema.String,
	description: Schema.optionalKey(Schema.NullOr(Schema.String)),
	iconUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
	/** Who is on the organization's own team; its owner leads a project's creators. */
	members: Schema.optionalKey(Schema.Array(TeamMember)),
}).pipe(
	Schema.encodeKeys({
		iconUrl: 'icon_url',
	}),
)
export type Organization = typeof Organization.Type

/** One disclosure a project makes, which Modrinth lists in its Details. */
export const Disclosure = Schema.Struct({
	type: Schema.String,
	note: Schema.optionalKey(Schema.NullOr(Schema.String)),
	/** What AI made, for `ai_content`: code, assets or text. */
	uses: Schema.optionalKey(Schema.Array(Schema.String)),
	/** `opt_in`, `opt_out` or `always_active`, for `telemetry`. */
	consent: Schema.optionalKey(Schema.String),
	dataCollected: Schema.optionalKey(Schema.Array(Schema.String)),
	features: Schema.optionalKey(Schema.Array(Schema.String)),
	sources: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				label: Schema.String,
				link: Schema.optionalKey(Schema.NullOr(Schema.String)),
				note: Schema.optionalKey(Schema.NullOr(Schema.String)),
			}),
		),
	),
	deletedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
}).pipe(Schema.encodeKeys({ dataCollected: 'data_collected', deletedAt: 'deleted_at' }))
export type Disclosure = typeof Disclosure.Type

export const LicenseText = Schema.Struct({ title: Schema.String, body: Schema.String })

export const Category = Schema.Struct({
	name: Schema.String,
	projectType: Schema.String,
	header: Schema.String,
	icon: Schema.String,
}).pipe(
	Schema.encodeKeys({
		projectType: 'project_type',
	}),
)
export type Category = typeof Category.Type

export const Loader = Schema.Struct({
	name: Schema.String,
	icon: Schema.String,
	supportedProjectTypes: Schema.Array(Schema.String),
}).pipe(
	Schema.encodeKeys({
		supportedProjectTypes: 'supported_project_types',
	}),
)
export type Loader = typeof Loader.Type

export const GameVersion = Schema.Struct({
	version: Schema.String,
	versionType: Schema.String,
	date: DateTime,
	major: Schema.Boolean,
}).pipe(
	Schema.encodeKeys({
		versionType: 'version_type',
	}),
)
export type GameVersion = typeof GameVersion.Type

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
			query: Schema.Struct({
				loaders: Schema.optionalKey(JsonList),
				gameVersions: Schema.optionalKey(JsonList),
				includeChangelog: Schema.optionalKey(Schema.Boolean),
			}).pipe(
				Schema.encodeKeys({ gameVersions: 'game_versions', includeChangelog: 'include_changelog' }),
			),
			success: Schema.Array(Version),
			error: projectNotFound,
		}),
	)
	.add(
		HttpApiEndpoint.get('search', '/v3/search', {
			query: Schema.Struct({
				query: Schema.optionalKey(Schema.String),
				/** Meilisearch syntax, such as `project_types = mod AND categories = fabric`. */
				newFilters: Schema.optionalKey(Schema.String),
				index: Schema.optionalKey(SearchIndex),
				offset: Schema.optionalKey(Schema.Int),
				limit: Schema.optionalKey(Schema.Int),
			}).pipe(Schema.encodeKeys({ newFilters: 'new_filters' })),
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
			query: Schema.Struct({
				ids: JsonList,
				includeChangelog: Schema.optionalKey(Schema.Boolean),
			}).pipe(Schema.encodeKeys({ includeChangelog: 'include_changelog' })),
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
				gameVersions: Schema.optionalKey(Schema.Array(Schema.String)),
				versionTypes: Schema.optionalKey(Schema.Array(VersionType)),
			}).pipe(Schema.encodeKeys({ gameVersions: 'game_versions', versionTypes: 'version_types' })),
			success: Schema.Record(Schema.String, Schema.Array(Version)),
		}),
	)

const ProjectsV3 = HttpApiGroup.make('projectsV3')
	.add(
		HttpApiEndpoint.get('getProject', '/v3/project/:id', {
			params: { id: Schema.String },
			success: ProjectV3,
			error: projectNotFound,
		}),
	)
	.add(
		HttpApiEndpoint.get('getDisclosures', '/v3/project/:id/disclosures', {
			params: { id: Schema.String },
			success: Schema.Struct({ disclosures: Schema.Array(Disclosure) }),
		}),
	)

const VersionsV3 = HttpApiGroup.make('versionsV3').add(
	HttpApiEndpoint.get('getVersions', '/v3/versions', {
		query: { ids: JsonList },
		success: Schema.Array(VersionV3),
	}),
)

const Organizations = HttpApiGroup.make('organizations').add(
	HttpApiEndpoint.get('getOrganizations', '/v3/organizations', {
		query: { ids: JsonList },
		success: Schema.Array(Organization),
	}),
)

const Users = HttpApiGroup.make('users')
	.add(
		HttpApiEndpoint.get('getUser', '/v2/user/:id', {
			params: { id: Schema.String },
			success: User,
			error: userNotFound,
		}),
	)
	.add(
		HttpApiEndpoint.get('getUserProjects', '/v2/user/:id/projects', {
			params: { id: Schema.String },
			success: Schema.Array(Project),
			error: userNotFound,
		}),
	)
	.add(
		HttpApiEndpoint.get('getUserOrganizations', '/v3/user/:id/organizations', {
			params: { id: Schema.String },
			success: Schema.Array(Organization),
			error: userNotFound,
		}),
	)
	.add(
		HttpApiEndpoint.get('getUserCollections', '/v3/user/:id/collections', {
			params: { id: Schema.String },
			success: Schema.Array(Collection),
			error: userNotFound,
		}),
	)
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
	// As `getTeams`, with `is_owner`, which v2 leaves out. The engine still reads v2's `Owner` role.
	.add(
		HttpApiEndpoint.get('getTeamsV3', '/v3/teams', {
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
		HttpApiEndpoint.get('getLicenseText', '/v2/tag/license/:id', {
			params: { id: Schema.String },
			success: LicenseText,
		}),
	)
	.add(
		HttpApiEndpoint.get('getGameVersions', '/v2/tag/game_version', {
			success: Schema.Array(GameVersion),
		}),
	)

export class ModrinthApi extends HttpApi.make('modrinth')
	.add(Projects)
	.add(Versions)
	.add(ProjectsV3)
	.add(VersionsV3)
	.add(Organizations)
	.add(Users)
	.add(Tags) {}
