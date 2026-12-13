/**
 * Modrinth's shapes the engine's content answers carry, snake_case included, and loader versions.
 * Screens call Modrinth itself, through `@amberite/client-runtime/modrinth`.
 */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { Manifest } from '@minecraft/meta-manifest'
import { EngineError, Num } from './shared'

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

export const ModrinthRpcs = RpcGroup.make(
	/** The versions of a mod loader for each game version. */
	Rpc.make('GetLoaderManifest', {
		payload: { loader: Schema.String },
		success: Manifest,
		error: EngineError,
	}),
)
