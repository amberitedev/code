import {
	Category,
	Collection,
	Disclosure,
	GameVersion,
	LicenseText,
	Loader,
	Organization,
	Project,
	ProjectNotFound,
	ProjectV3,
	SearchIndex,
	SearchResults,
	TeamMember,
	User,
	UserNotFound,
	Version,
	VersionNotFound,
	VersionV3,
} from '@amberite/contracts/modrinth'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { HttpClientError } from 'effect/http'
import { Query } from 'effect/ui'

import { Modrinth } from '../modrinth.ts'

/** What any Modrinth call can fail with: the network, or an answer the contract cannot read. */
const Unreachable = [
	Schema.instanceOf(HttpClientError.HttpClientError),
	Schema.instanceOf(Schema.SchemaError),
] as const

/** A Modrinth project by id or slug. */
export class GetProject extends Query.Service<GetProject>()('modrinth/GetProject', {
	args: { id: Schema.String },
	success: Project,
	error: Schema.Union([ProjectNotFound, ...Unreachable]),
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					modrinth.getProject(id),
		),
	)
}

/** A project as v3 has it, for what v2 lacks: whether it is a server project, and its server. */
export class GetProjectV3 extends Query.Service<GetProjectV3>()('modrinth/GetProjectV3', {
	args: { id: Schema.String },
	success: ProjectV3,
	error: Schema.Union([ProjectNotFound, ...Unreachable]),
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					modrinth.api.projectsV3.getProject({ params: { id } }),
		),
	)
}

/** What a project says about itself beyond its description: AI use, ads, telemetry and so on. */
export class GetDisclosures extends Query.Service<GetDisclosures>()('modrinth/GetDisclosures', {
	args: { id: Schema.String },
	success: Schema.Array(Disclosure),
	error: Schema.Union(Unreachable),
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					Effect.map(
						modrinth.api.projectsV3.getDisclosures({ params: { id } }),
						(found) => found.disclosures,
					),
		),
	)
}

/** The full text of a license by its SPDX id. */
export class GetLicenseText extends Query.Service<GetLicenseText>()('modrinth/GetLicenseText', {
	args: { id: Schema.String },
	success: LicenseText,
	error: Schema.Union(Unreachable),
	staleTime: '10 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					modrinth.api.tags.getLicenseText({ params: { id } }),
		),
	)
}

/** The organization that owns a project, with its members. */
export class GetOrganization extends Query.Service<GetOrganization>()('modrinth/GetOrganization', {
	args: { id: Schema.String },
	success: Schema.NullOr(Organization),
	error: Schema.Union(Unreachable),
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					Effect.map(
						modrinth.api.organizations.getOrganizations({ query: { ids: [id] } }),
						(found) => found[0] ?? null,
					),
		),
	)
}

/** A Modrinth version by id. */
export class GetVersion extends Query.Service<GetVersion>()('modrinth/GetVersion', {
	args: { id: Schema.String },
	success: Version,
	error: Schema.Union([VersionNotFound, ...Unreachable]),
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					modrinth.getVersion(id),
		),
	)
}

/** Versions as v3 has them, for what v2 lacks: where each runs, and what a modpack runs on. */
export class GetVersionsV3 extends Query.Service<GetVersionsV3>()('modrinth/GetVersionsV3', {
	args: { ids: Schema.Array(Schema.String) },
	success: Schema.Array(VersionV3),
	error: Schema.Union(Unreachable),
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ ids }) =>
					ids.length === 0
						? Effect.succeed([])
						: modrinth.api.versionsV3.getVersions({ query: { ids } }),
		),
	)
}

/** A project's versions, newest first, only those for `loaders` and `gameVersions` when given. */
export class GetProjectVersions extends Query.Service<GetProjectVersions>()(
	'modrinth/GetProjectVersions',
	{
		args: {
			id: Schema.String,
			loaders: Schema.optional(Schema.Array(Schema.String)),
			gameVersions: Schema.optional(Schema.Array(Schema.String)),
		},
		success: Schema.Array(Version),
		error: Schema.Union([ProjectNotFound, ...Unreachable]),
		staleTime: '5 minutes',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id, loaders, gameVersions }) =>
					modrinth.api.projects.getProjectVersions({
						params: { id },
						query: {
							...(loaders === undefined ? {} : { loaders }),
							...(gameVersions === undefined ? {} : { gameVersions }),
						},
					}),
		),
	)
}

/** One page of Modrinth's v3 search, which finds servers too. */
export class SearchProjects extends Query.Service<SearchProjects>()('modrinth/SearchProjects', {
	args: {
		query: Schema.String,
		/** Clauses of Modrinth's v3 filter language, all of which must hold. */
		filters: Schema.Array(Schema.String),
		index: SearchIndex,
		offset: Schema.Number,
		limit: Schema.Number,
	},
	success: SearchResults,
	error: Schema.Union(Unreachable),
	staleTime: '1 minute',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ query, filters, index, offset, limit }) =>
					modrinth.api.projects.search({
						query: {
							...(query === '' ? {} : { query }),
							...(filters.length === 0 ? {} : { newFilters: filters.join(' AND ') }),
							index,
							offset,
							limit,
						},
					}),
		),
	)
}

/** A team's members, by the team's id: a project's `team`. */
export class GetTeamMembers extends Query.Service<GetTeamMembers>()('modrinth/GetTeamMembers', {
	args: { id: Schema.String },
	success: Schema.Array(TeamMember),
	error: Schema.Union(Unreachable),
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					modrinth.getTeam(id),
		),
	)
}

/** A Modrinth user by id or username. */
export class GetUser extends Query.Service<GetUser>()('modrinth/GetUser', {
	args: { id: Schema.String },
	success: User,
	error: Schema.Union([UserNotFound, ...Unreachable]),
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					modrinth.api.users.getUser({ params: { id } }),
		),
	)
}

/** The projects a user is a member of. */
export class GetUserProjects extends Query.Service<GetUserProjects>()('modrinth/GetUserProjects', {
	args: { id: Schema.String },
	success: Schema.Array(Project),
	error: Schema.Union([UserNotFound, ...Unreachable]),
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					modrinth.api.users.getUserProjects({ params: { id } }),
		),
	)
}

/** The organizations a user is a member of. */
export class GetUserOrganizations extends Query.Service<GetUserOrganizations>()(
	'modrinth/GetUserOrganizations',
	{
		args: { id: Schema.String },
		success: Schema.Array(Organization),
		error: Schema.Union([UserNotFound, ...Unreachable]),
		staleTime: '5 minutes',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					modrinth.api.users.getUserOrganizations({ params: { id } }),
		),
	)
}

/** The collections a user made. */
export class GetUserCollections extends Query.Service<GetUserCollections>()(
	'modrinth/GetUserCollections',
	{
		args: { id: Schema.String },
		success: Schema.Array(Collection),
		error: Schema.Union([UserNotFound, ...Unreachable]),
		staleTime: '5 minutes',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ id }) =>
					modrinth.api.users.getUserCollections({ params: { id } }),
		),
	)
}

/** Modrinth's tags: categories, loaders and game versions, which change rarely. */
export const Tags = Schema.Struct({
	categories: Schema.Array(Category),
	loaders: Schema.Array(Loader),
	gameVersions: Schema.Array(GameVersion),
})
export type Tags = typeof Tags.Type

export class GetTags extends Query.Service<GetTags>()('modrinth/GetTags', {
	success: Tags,
	error: Schema.Union(Unreachable),
	staleTime: '1 hour',
	persist: true,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			({ api }) =>
				() =>
					Effect.all(
						{
							categories: api.tags.getCategories(),
							loaders: api.tags.getLoaders(),
							gameVersions: api.tags.getGameVersions(),
						},
						{ concurrency: 'unbounded' },
					),
		),
	)
}
