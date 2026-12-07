import type { KnownPropertiesFields, Loader, PatchPropertiesFields } from '@amberite/contracts/core'
import { ApiCallError } from '@amberite/shared/errors'
import { Schema } from 'effect'
import { Command, UiSchema } from 'effect/ui'

/** What a server is set up with. */
export const ServerSetup = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('loader'),
		loader: Schema.String,
		loaderVersion: Schema.NullOr(Schema.String),
		gameVersion: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('modpack'),
		projectId: Schema.String,
		versionId: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('pack-file'),
		file: Schema.declare((input: unknown): input is Blob => input instanceof Blob),
	}),
])
export type ServerSetup = typeof ServerSetup.Type

const LOADERS: Loader[] = ['Vanilla', 'Fabric', 'Quilt', 'Forge', 'NeoForge', 'Paper']

/** The loader a Core installs for the panel's name of one, such as `neoforge`. */
export function serverLoader(name: string): Loader {
	const found = LOADERS.find((each) => each.toLowerCase() === name.replace('_', '').toLowerCase())
	if (!found) throw new Error('A Core installs Vanilla, Fabric, Quilt, Forge, NeoForge, and Paper.')
	return found
}

/** The settings of a creation flow, without the ones it left unset. */
export function knownProperties(
	known: Record<string, string | null | undefined>,
): KnownPropertiesFields {
	return Object.fromEntries(Object.entries(known).filter(([, value]) => typeof value === 'string'))
}

/** How a `SetUpServer` run goes: a pack file's upload, then the end. */
export const ServerSetupProgress = UiSchema.TaggedEnum({
	Uploaded: { loaded: Schema.Number, total: Schema.Number, progress: Schema.Number },
	Finished: {},
})
export type ServerSetupProgress = typeof ServerSetupProgress.Type

/**
 * Sets server `serverId` up with `setup` once the world settings a creation flow chose are written.
 * A loader is a long op on the Core, which this waits for; a modpack installs as the Core's job.
 * The App provides the layer (`setUpServer` in the old `composables/server-setup.ts`): it reports
 * each upload step of a pack file, then `Finished`.
 */
export class SetUpServer extends Command.Service<SetUpServer>()('servers/SetUpServer', {
	args: {
		coreId: Schema.String,
		serverId: Schema.String,
		setup: ServerSetup,
		properties: Schema.optional(
			Schema.declare(
				(input: unknown): input is PatchPropertiesFields =>
					typeof input === 'object' && input !== null,
			),
		),
	},
	success: ServerSetupProgress,
	error: ApiCallError,
	stream: true,
}) {}

/** Installs Modrinth versions on a server, one by one, each without its dependencies. */
export class AddServerVersions extends Command.Service<AddServerVersions>()(
	'servers/AddServerVersions',
	{
		args: {
			coreId: Schema.String,
			serverId: Schema.String,
			versionIds: Schema.Array(Schema.String),
		},
		error: ApiCallError,
	},
) {}
