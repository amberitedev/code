import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeUtil from 'node:util'
import type { IconConfig, ModLoader } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Stream from 'effect/Stream'

import { type App, FixtureError, state, step, until } from '../src/context.ts'
import { desktop, type Engine, engine } from '../src/engine.ts'
import { patch, sql } from '../src/rows.ts'
import { pinnedVersion } from './mods.ts'

/** An icon made in the icon editor: its settings, and the image the editor drew of them. */
export interface Icon {
	readonly config: IconConfig
	readonly image: Uint8Array
}

/** The icon of every share a fixture gives none, so each one carries an `IconConfig`. */
export const ICON: Icon = {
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
}

/** The backgrounds of the icon editor icons drawn in `packages/fixtures/icons`, by symbol. */
const BACKGROUNDS = {
	campfire: ['#0B9F21', '#4FD24B'],
	cogwheel: ['#FF8D29', '#FFB452'],
	grass_block: ['#227EFF', '#5EC1FF'],
	space_helmet: ['#4739FF', '#6670FF'],
} as const
export type IconSymbol = keyof typeof BACKGROUNDS

/** An icon as the icon editor makes it. */
export function editorIcon(symbol: IconSymbol): Icon {
	const [top_color, bottom_color] = BACKGROUNDS[symbol]
	return {
		config: {
			background: { type: 'linear-top-down-gradient', top_color, bottom_color },
			symbol,
		},
		image: NodeFS.readFileSync(new URL(`../icons/${symbol}.png`, import.meta.url)),
	}
}

/**
 * Fails unless the backend holds `config` for `share`. The engine only logs a warning
 * when sending an icon up fails, so without this a fixture would pass with the feature broken.
 */
export async function expectIcon(
	share: string,
	name: string,
	config: IconConfig = ICON.config,
): Promise<void> {
	const [row] = await sql('backend', 'SELECT icon_config FROM shared_instances WHERE id = ?', [
		share,
	])
	const stored = typeof row?.icon_config === 'string' ? JSON.parse(row.icon_config) : null
	if (!NodeUtil.isDeepStrictEqual(stored, config)) {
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
		readonly icon?: IconSymbol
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
	await step(`${owner.name} installs "${spec.name}"`, () =>
		installed(owner, id, (rpc) =>
			rpc.CreateInstance({
				instanceId: id,
				name: spec.name,
				gameVersion: spec.gameVersion,
				loader,
				loaderVersion: spec.loaderVersion ?? null,
				iconPath: null,
				iconConfig: null,
				link: null,
			}),
		),
	)
	const [made] = await engine(owner, (rpc) => rpc.GetInstances({ ids: [id] }))
	if (!made)
		throw new FixtureError({
			message: `${owner.name}'s App installed "${spec.name}" but does not list it.`,
		})
	const ref = { instanceId: made.id }
	const dir = NodePath.join(owner.dir, 'profiles', made.path)

	if (mods.length > 0) {
		await step(`${owner.name} adds ${mods.length} to "${spec.name}"`, async () => {
			await Promise.all(
				mods.map(async ({ mod, version }) => {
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
				}),
			)
			// The App answers before it has listed the files it downloaded, and a publish reads that list.
			await listsContent(owner, made.id, mods.length)
		})
	}
	for (const [path, content] of files) {
		const file = NodePath.join(dir, path)
		NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
		NodeFS.writeFileSync(file, content)
	}
	const icon = spec.icon ? editorIcon(spec.icon) : members.length > 0 ? ICON : undefined
	if (icon) await engine(owner, (rpc) => rpc.SetEditedInstanceIcon({ ...ref, ...icon }))
	if (members.length === 0)
		return { kind: 'instance', id: made.id, name: spec.name, owner, dir, share: null }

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
	await expectIcon(share.id, spec.name, icon?.config)
	// That first version leaves loose files out; they go up in a second one, before anyone joins.
	if (files.length > 0) {
		const preview = await engine(owner, (rpc) => rpc.GetSharedInstancePublishPreview(ref))
		const paths = (preview?.files ?? []).filter((file) => !file.blocked).map((file) => file.path)
		await step(`${owner.name} shares the files of "${spec.name}"`, () =>
			engine(owner, (rpc) =>
				rpc.PublishSharedInstance({
					...ref,
					filePaths: paths,
					removedPaths: [],
					serverCoreId: null,
				}),
			),
		)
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
		// As in the App, where an accepted invite stops showing.
		await desktop(member, (rpc) =>
			rpc.WatchNotifications().pipe(
				Stream.take(1),
				Stream.flatMap((notifications) =>
					Stream.fromIterable(
						notifications.filter(({ body }) => body['shared_instance_id'] === share.id),
					),
				),
				Stream.runForEach(({ id }) => rpc.ReadNotification({ id })),
			),
		)
		const joined = `local:${NodeCrypto.randomUUID()}`
		await step(`${member.name} joins "${spec.name}"`, () =>
			installed(member, joined, (rpc) =>
				rpc.CreateSharedInstance({
					instanceId: joined,
					sharedInstanceId: share.id,
					name: spec.name,
					managerId: owner.account.id,
					serverManagerName: null,
					serverManagerIconUrl: null,
					instanceIconUrl: null,
					instanceIconConfig: icon?.config ?? null,
				}),
			),
		)
	}
	return { kind: 'instance', id: made.id, name: spec.name, owner, dir, share: share.id }
}

/** Makes `made` last played `hoursAgo`, and for `hours` in all, which only playing it does. */
export async function played(
	{ owner, id }: Instance,
	{ hoursAgo, hours }: { readonly hoursAgo: number; readonly hours: number },
): Promise<void> {
	await patch(
		owner,
		'instances',
		{ id },
		{
			last_played: Math.floor(Date.now() / 1000) - hoursAgo * 3600,
			submitted_time_played: hours * 3600,
		},
		{ live: true },
	)
	// Changes nothing, but tells the App's open windows to read the instance again.
	await engine(owner, (rpc) => rpc.EditInstance({ id, update: {} }))
}

/** Waits until the App lists `count` content files of an instance. */
export function listsContent(owner: App, instanceId: string, count: number): Promise<boolean> {
	return until(`${owner.name}'s App lists ${count} content files`, async () => {
		await engine(owner, (rpc) => rpc.SyncContentFiles({ instanceId }))
		const listed = await engine(owner, (rpc) => rpc.ListInstanceProjects({ instanceId }))
		return Object.keys(listed).length >= count
	})
}

/**
 * Runs the install `start` makes of `instanceId` and returns once it has finished, or fails with
 * the engine's own reason. A failed install waits to be resumed and never answers the call, so its
 * failure comes from the list of runs. That list alone cannot tell a finished run from one it does
 * not show yet.
 */
export async function installed<A, E>(
	app: App,
	instanceId: string,
	start: (rpc: Engine) => Effect.Effect<A, E>,
): Promise<void> {
	const reason = await engine(app, (rpc) =>
		Effect.raceFirst(
			Effect.as(start(rpc), undefined),
			rpc.WatchWorkflows().pipe(
				Stream.map((runs) => runs.find((run) => run.instanceId === instanceId)?.status),
				Stream.filter((status) => status?._tag === 'Failed'),
				Stream.runHead,
				Effect.flatMap(
					Option.match({
						onNone: () => Effect.never,
						onSome: ({ error }) => Effect.succeed(`${error.message} ${String(error.cause)}`),
					}),
				),
			),
			// A first install downloads Minecraft, the loader and Java.
		).pipe(Effect.timeout('15 minutes')),
	)
	if (reason !== undefined)
		throw new FixtureError({ message: `${app.name}'s App could not install: ${reason}` })
}
