import { FileNotFound } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'

import { content, joined, page, playing, survival, world } from './instances.ts'
import { withNames } from './names.ts'
import { file, type State } from './servers.ts'
import { still } from './world.ts'

const [sodium, lithium, ...others] = content
/** One with an update, one off, one frozen, and one Modrinth does not know. */
const mixed = [
	...(sodium === undefined ? [] : [sodium]),
	...(lithium === undefined ? [] : [{ ...lithium, enabled: false }]),
	...others.map((row, index) => (index === 0 ? { ...row, locked: true } : row)),
	...others.slice(0, 1).map((row) => ({
		...row,
		path: 'mods/§amy-own-mod.jar',
		file_name: 'my-own-mod.jar',
		hash: 'own',
		project_id: null,
		version_id: null,
		embedded_metadata: { name: '§aMy own mod', version: '1.2.3', icon_path: null },
	})),
].map(withNames)

/** Three updates, and one whose only update is the version it has, for Update all. */
const updates = content
	.map((row) =>
		row.project_id === 'gvQqBUqZ'
			? { ...row, version_id: 'XQJtuOTA', update_version_id: 'N08Z8wog' }
			: row.project_id === 'YL57xq9U'
				? { ...row, version_id: 'zsoi0dso', update_version_id: 'bAo1Qhte' }
				: row.project_id === 'mOgUt4GM'
					? { ...row, update_version_id: row.version_id }
					: row,
	)
	.map(withNames)

/** A game that would not start, in which mclo.gs finds one problem. */
const CRASH = `[12:00:00] [main/INFO]: Loading Minecraft 1.21.1 with Fabric Loader 0.16.5
[12:00:01] [main/ERROR]: Incompatible mods found!
net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!
A potential solution has been determined, this may resolve your problem:
	 - Install fabric-api, any version.
More details:
	 - Mod 'Sodium' (sodium) 0.6.0 requires any version of fabric-api, which is missing!
`

/** Each state of an instance's Content, Files, Logs and Screenshots, by the name it opens with. */
export const CONTENT_STATES: Readonly<Record<string, State>> = {
	'instance-content': page(),
	'content-mixed': page({ engine: { WatchContent: () => still(mixed) } }),
	'instance-content-empty': page({ engine: { WatchContent: () => still([]) } }),
	'content-locked': page({ survival: survival({ contentLocked: true }) }),
	'instance-content-pack': { at: '/instance/modpack', world: world() },
	'content-shared': page({ survival: joined() }),
	'content-uploaded-pack': page({
		survival: survival({
			link: {
				_tag: 'ImportedModpack',
				name: 'My own pack',
				filename: 'my-own-pack.mrpack',
				projectId: null,
				versionId: null,
				versionNumber: null,
			},
		}),
	}),
	'content-server-project': page({
		survival: survival({
			link: {
				_tag: 'ServerProjectModpack',
				serverProjectId: 'AANobbMI',
				contentProjectId: 'P7dR8mSH',
				contentVersionId: 'v1',
			},
		}),
	}),
	'instance-files': page({}, '/files'),
	'instance-files-empty': page(
		{ engine: { ListInstanceFiles: () => Effect.succeed([]) } },
		'/files',
	),
	'files-error': page(
		{ engine: { ListInstanceFiles: () => Effect.fail(new FileNotFound({ path: 'saves' })) } },
		'/files',
	),
	'files-mods': page(
		{
			engine: {
				ListInstanceFiles: () =>
					Effect.succeed(
						['fabric-api.jar', 'lithium.jar', 'sodium.jar', 'iris.jar'].map((name) => ({
							...file(name, 'file', 1_048_576),
							path: `mods/${name}`,
							readOnly: true,
						})),
					),
			},
		},
		'/files?path=mods',
	),
	'files-editor': page({}, '/files?editing=options.txt'),
	logs: page({}, '/logs'),
	'logs-running': page({ engine: playing }, '/logs'),
	'logs-crash': page(
		{ engine: { WatchLiveLog: () => still({ _tag: 'Buffered' as const, output: CRASH }) } },
		'/logs',
	),
	screenshots: { at: '/screenshots', world: world() },
	'screenshots-empty': {
		at: '/screenshots',
		world: world({ desktop: { WatchScreenshots: () => still([]) } }),
	},
	'screenshots-error': {
		at: '/screenshots',
		world: world({
			desktop: {
				WatchScreenshots: () =>
					Stream.die(new Error('The App could not read the screenshots folder.')),
			},
		}),
	},
	'instance-content-updates': page({ engine: { WatchContent: () => still(updates) } }),
}
