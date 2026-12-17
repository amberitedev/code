import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeUtil from 'node:util'
import type { ModLoader, WorkflowRun } from '@amberite/contracts/engine'
import { localSharing } from '@amberite/contracts/app'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'

import { call } from '../src/call.ts'
import { type App, type Core, FixtureError, state, step, until } from '../src/context.ts'
import { engine } from '../src/engine.ts'
import { sql } from '../src/rows.ts'
import { pinnedVersion } from './mods.ts'

/** The icon editor icon of every share a fixture makes, so each one carries an `IconConfig`. */
export const ICON = {
	config: {
		background: {
			type: 'linear-top-down-gradient',
			top_color: '#4f9d69',
			bottom_color: '#1f3b2c',
		},
		symbol: 'pickaxe',
	},
	// A 1x1 PNG: the engine keeps the image the editor rendered beside its settings.
	image: Buffer.from(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
		'base64',
	),
} as const

/**
 * Fails unless the backend holds `ICON`'s settings for `share`. The engine only logs a warning
 * when sending an icon up fails, so without this a fixture would pass with the feature broken.
 */
export async function expectIcon(share: string, name: string): Promise<void> {
	const [row] = await sql('backend', 'SELECT icon_config FROM shared_instances WHERE id = ?', [
		share,
	])
	const stored = typeof row?.icon_config === 'string' ? JSON.parse(row.icon_config) : null
	if (!NodeUtil.isDeepStrictEqual(stored, ICON.config)) {
		throw new FixtureError({
			message: `The share of "${name}" should hold the icon its owner set, but the backend has ${row?.icon_config ?? 'no share'}. The engine logs why sending it up failed.`,
		})
	}
}

export interface Instance {
	readonly kind: 'instance'
	readonly id: string
	readonly name: string
	readonly owner: App
	/** Its folder in the owner's App, with `mods/`, `config/` and the rest. */
	readonly dir: string
	/** The share's id on the backend, or `null` when it is not shared. */
	readonly share: string | null
}

/**
 * An instance in `owner`'s App, installed with `mods` (names from `mods.ts`, or Modrinth version
 * ids) and loose `files`, and shared with `sharedWith` (Apps of the owner's friends), which accept
 * the invite. Sharing files needs a paired Core. Returns once all of it has finished.
 */
export async function instance(
	owner: App,
	spec: {
		readonly name: string
		readonly gameVersion: string
		readonly loader?: ModLoader
		readonly loaderVersion?: string
		readonly mods?: ReadonlyArray<string>
		readonly files?: Readonly<Record<string, string>>
		readonly sharedWith?: ReadonlyArray<App>
	},
): Promise<Instance> {
	const loader = spec.loader ?? 'vanilla'
	const members = spec.sharedWith ?? []
	const files = Object.entries(spec.files ?? {})
	const mods = (spec.mods ?? []).map((mod) => ({
		mod,
		version: pinnedVersion(mod, loader, spec.gameVersion),
	}))
	const paired = state.stack?.cores.some((core) => core.owner !== null)
	if (members.length > 0 && files.length > 0 && !paired) {
		throw new FixtureError({
			message: `"${spec.name}" shares loose files, which are kept on a paired Core, and this stack has none. Add one: cores: [{ owner: '${owner.name}' }]`,
		})
	}

	const id = `local:${NodeCrypto.randomUUID()}`
	await step(`${owner.name} installs "${spec.name}"`, async () =>
		finished(
			owner,
			await engine(owner, (rpc) =>
				rpc.CreateInstanceDiscard({
					instanceId: id,
					name: spec.name,
					gameVersion: spec.gameVersion,
					loader,
					loaderVersion: spec.loaderVersion ?? null,
					iconPath: null,
					iconConfig: null,
				}),
			),
		),
	)
	const [made] = await engine(owner, (rpc) => rpc.GetInstances({ ids: [id] }))
	if (!made)
		throw new FixtureError({
			message: `${owner.name}'s App installed "${spec.name}" but does not list it.`,
		})
	const ref = { instanceId: made.id }
	const dir = NodePath.join(owner.dir, 'profiles', made.path)

	const listed = async () =>
		Object.keys(await engine(owner, (rpc) => rpc.ListInstanceProjects(ref))).length
	for (const { mod, version } of mods) {
		const before = await listed()
		try {
			await engine(owner, (rpc) =>
				rpc.AddProjectFromVersion({
					...ref,
					versionId: version,
					reason: 'standalone',
					dependentOnVersionId: null,
				}),
			)
		} catch (error) {
			throw new FixtureError({
				message: `The mod ${mod} (Modrinth version ${version}) did not install. If Modrinth no longer has that version, pin another in packages/fixtures/kit/mods.ts. ${error instanceof Error ? error.message : String(error)}`,
			})
		}
		// The App answers before it has listed the file it downloaded, and a publish reads that list.
		await step(`${owner.name} adds the mod ${mod}`, () =>
			until(`"${spec.name}" lists the mod ${mod}`, async () => {
				await engine(owner, (rpc) => rpc.SyncContentFiles(ref))
				return (await listed()) > before
			}),
		)
	}
	for (const [path, content] of files) {
		const file = NodePath.join(dir, path)
		NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
		NodeFS.writeFileSync(file, content)
	}
	if (members.length === 0)
		return { kind: 'instance', id: made.id, name: spec.name, owner, dir, share: null }

	await engine(owner, (rpc) => rpc.SetEditedInstanceIcon({ ...ref, ...ICON }))
	// As in the App, the first invite creates the share and publishes its first version.
	const invited = await step(`${owner.name} shares "${spec.name}"`, () =>
		engine(owner, (rpc) =>
			rpc.InviteSharedInstanceUsers({
				...ref,
				userIds: members.map((member) => member.account.id),
			}),
		),
	)
	const share = await engine(owner, (rpc) => rpc.EnsureSharedInstance(ref))
	await expectIcon(share.id, spec.name)
	// That first version leaves loose files out; they go up in a second one, before anyone joins.
	if (files.length > 0) {
		const preview = await engine(owner, (rpc) => rpc.GetSharedInstancePublishPreview(ref))
		const paths = (preview?.files ?? []).filter((file) => !file.blocked).map((file) => file.path)
		await step(`${owner.name} shares the files of "${spec.name}"`, async () => {
			await call(owner, localSharing.publishSharedInstance, null, {
				op: NodeCrypto.randomUUID(),
				instance_id: made.id,
				file_paths: paths,
				removed_paths: [],
				server_core_id: null,
			})
			// The publish runs in the background and reports nothing: its new version shows it ended.
			await until(
				`"${spec.name}" publishes a version with its files (the App's log says why not)`,
				async () => {
					const published = await engine(owner, (rpc) => rpc.GetSharedInstancePublishPreview(ref))
					const shared = new Set(
						published?.files.filter((file) => file.shared).map((file) => file.path),
					)
					return (
						(published?.latestVersion ?? 0) > (preview?.latestVersion ?? 0) &&
						paths.every((path) => shared.has(path))
					)
				},
				{ timeoutMs: 15 * 60_000, everyMs: 1000 },
			)
		})
	}
	for (const member of members) {
		if (!invited.users.some((user) => user.id === member.account.id)) {
			throw new FixtureError({
				message: `${owner.name} could not invite ${member.name} to "${spec.name}". An invite needs them to be friends: await friends(${owner.name}, ${member.name})`,
			})
		}
		await engine(member, (rpc) =>
			rpc.AcceptPendingSharedInstanceInvite({ sharedInstanceId: share.id }),
		)
		await step(`${member.name} joins "${spec.name}"`, async () =>
			finished(
				member,
				await engine(member, (rpc) =>
					rpc.CreateSharedInstanceDiscard({
						instanceId: `local:${NodeCrypto.randomUUID()}`,
						sharedInstanceId: share.id,
						name: spec.name,
						managerId: owner.account.id,
						serverManagerName: null,
						serverManagerIconUrl: null,
						instanceIconUrl: null,
						instanceIconConfig: ICON.config,
					}),
				),
			),
		)
	}
	return { kind: 'instance', id: made.id, name: spec.name, owner, dir, share: share.id }
}

/** Waits for the install run `executionId` to end, and fails with the engine's own reason when it fails. */
export async function finished(who: App | Core, executionId: string): Promise<void> {
	const name = who.kind === 'app' ? `${who.name}'s App` : `Core ${who.index}`
	const failed = (run: WorkflowRun) =>
		run.status._tag === 'Failed'
			? `${run.status.error.message} ${String(run.status.error.cause)}`
			: undefined
	// Undefined while the run goes on, null once it is gone, or why it failed. A finished run is removed.
	const outcome = await engine(who, (rpc) =>
		rpc.WatchWorkflows().pipe(
			Stream.map((runs) => {
				const run = runs.find((row) => row.executionId === executionId)
				return run ? failed(run) : null
			}),
			Stream.filter((each) => each !== undefined),
			Stream.runHead,
			// A first install downloads Minecraft, the loader and Java.
			Effect.timeout('15 minutes'),
		),
	)
	const reason = outcome._tag === 'Some' ? outcome.value : 'the run never ended'
	if (reason !== null) throw new FixtureError({ message: `${name} could not install: ${reason}` })
}
