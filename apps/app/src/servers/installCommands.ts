import { Cores } from '@amberite/client-runtime/core'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { LinkedModpackTag } from '@amberite/client-runtime/queries/content/InstanceContent'
import { LinkedInstance, LinkedPackState } from '@amberite/contracts/core'
import type { ContentRow } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'
import { engines, onEngine } from '../content/engineCall.ts'
import { ContentChange } from '../installation/IncompatibleContentModal.ts'
import { Installation } from '../installation/InstallationSettings.ts'
import { ActionFailed } from '../playing/commands.ts'
import { onCore } from './onCore.ts'

const At = { coreId: Schema.String, coreName: Schema.String, serverId: Schema.String }

const explain = Effect.catchCause((cause: Parameters<typeof causeMessage>[0]) =>
	Effect.fail(new ActionFailed({ reason: causeMessage(cause) })),
)

/**
 * The addons to turn off before a change. One from outside Modrinth cannot be checked against the
 * new game version, so `disableIncompatible` turns it off too.
 */
export const addonsToDisable = (
	rows: ReadonlyArray<ContentRow>,
	change: ContentChange,
	compatible: ReadonlySet<string>,
) =>
	change === 'keep'
		? []
		: rows.flatMap(({ path, server, version_id }) =>
				server === undefined ||
				(change === 'disableIncompatible' && version_id !== null && compatible.has(version_id))
					? []
					: (['server', 'player'] as const)
							.filter((side) => !server[side === 'server' ? 'disabled_server' : 'disabled_player'])
							.map((side) => ({ projectPath: path, side })),
			)

interface Change {
	readonly coreId: string
	readonly coreName: string
	readonly serverId: string
	readonly installation: Installation
	readonly content: ContentChange
}

/** Turns off what `content` says, then installs the loader and game version. */
export const makeChangeInstallation = Effect.gen(function* () {
	const cores = yield* Cores
	const modrinth = yield* Modrinth
	const context = yield* engines
	return Effect.fn('changeInstallation')(function* ({
		coreId,
		coreName,
		serverId,
		installation,
		content,
	}: Change) {
		const install = onCore(cores, coreId, (core) =>
			core.InstallLoader({ serverId, ...installation }),
		)
		if (content === 'keep') return yield* install
		const turnedOff = yield* onEngine({ _tag: 'Core', coreId, name: coreName }, (engine) =>
			Effect.gen(function* () {
				const rows = Option.getOrElse(
					yield* engine.WatchContent({ instanceId: serverId }).pipe(Stream.runHead),
					() => [],
				)
				const ids = rows.flatMap((row) => row.version_id ?? [])
				const versions =
					content === 'disableAll' || ids.length === 0
						? []
						: yield* modrinth.api.versions.getVersions({ query: { ids } })
				const compatible = new Set(
					versions
						.filter(({ gameVersions }) => gameVersions.includes(installation.gameVersion))
						.map(({ id }) => id),
				)
				const addons = addonsToDisable(rows, content, compatible)
				for (const addon of addons)
					yield* engine.SetSide({ instanceId: serverId, ...addon, enabled: false })
				return addons.length > 0
			}),
		).pipe(Effect.provideContext(context))
		yield* turnedOff
			? install.pipe(
					Effect.catchCause((cause) =>
						Effect.fail(new ActionFailed({ reason: `${causeMessage(cause)} ${STAYS_OFF}` })),
					),
				)
			: install
	})
})

const STAYS_OFF =
	'The content that was turned off for this stays off. Turn it back on in the Content tab.'

/** Installs another loader or game version on a stopped server, once `content` is turned off. */
export class ChangeInstallation extends Command.Service<ChangeInstallation>()(
	'servers/ChangeInstallation',
	{ args: { ...At, installation: Installation, content: ContentChange }, error: ActionFailed },
) {
	static readonly layer = this.toLayer(
		Effect.map(makeChangeInstallation, (change) => (args) => change(args).pipe(explain)),
	)
}

/**
 * Installs the loader of a stopped server again and then what its instance pushed last, which also
 * follows the instance again: a Core lets go of it when only the loader is installed.
 */
const applyAgain = Effect.fn('RepairServer.applyAgain')(function* (
	cores: Cores['Service'],
	coreId: string,
	serverId: string,
	{ id, name, sharedInstanceId }: LinkedInstance,
	installation: Installation | null,
) {
	if (sharedInstanceId === null)
		return yield* new ActionFailed({ reason: `Push ${name} to this server again to repair it.` })
	if (installation !== null)
		yield* onCore(cores, coreId, (core) => core.InstallLoader({ serverId, ...installation }))
	const applied = yield* onCore(cores, coreId, (core) =>
		core
			.FollowInstance({
				serverId,
				instanceId: id,
				instanceName: name,
				sharedInstanceId,
				restart: false,
			})
			.pipe(
				Effect.andThen(
					core.WatchServers().pipe(
						Stream.map(
							(servers) =>
								servers.find((server) => server.serverId === serverId)?.linkedInstance ?? null,
						),
						Stream.filter(
							(linked) =>
								linked === null || linked.state === 'upToDate' || linked.state === 'failed',
						),
						Stream.runHead,
					),
				),
			),
	)
	const linked = Option.getOrNull(applied)
	if (linked?.state !== 'upToDate')
		return yield* new ActionFailed({ reason: linked?.error ?? `${name} was not installed again.` })
})

/** What a repair installs again. */
export const Repair = Schema.TaggedUnion({
	Pack: {},
	Loader: { installation: Installation },
	/** The instance's own pack, or `installation` and its last push when it has none. */
	Instance: { linked: LinkedInstance, installation: Schema.NullOr(Installation) },
})

/** Installs again what the server runs. Answers once done. */
export class RepairServer extends Command.Service<RepairServer>()('servers/RepairServer', {
	args: { ...At, repair: Repair },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const context = yield* engines
			return ({ coreId, coreName, serverId, repair }) => {
				const repairPack = onEngine({ _tag: 'Core', coreId, name: coreName }, (engine) =>
					engine.RepairContent({ instanceId: serverId }),
				).pipe(Effect.asVoid)
				return Repair.match(repair, {
					Pack: () => repairPack,
					Loader: ({ installation }) =>
						onCore(cores, coreId, (core) => core.InstallLoader({ serverId, ...installation })).pipe(
							Effect.asVoid,
						),
					Instance: ({ linked, installation }) =>
						repairPack.pipe(
							Effect.catchTags({
								FollowsNoPack: () => applyAgain(cores, coreId, serverId, linked, installation),
							}),
						),
				}).pipe(explain, Effect.provideContext(context))
			}
		}),
	)
}

/** Stops a server following its App instance. Its content stays. */
export class UnlinkInstance extends Command.Service<UnlinkInstance>()('servers/UnlinkInstance', {
	args: { ...At, state: LinkedPackState },
	error: ActionFailed,
	// An instance made from a Modrinth modpack leaves the server on that modpack.
	invalidates: () => [LinkedModpackTag],
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const context = yield* engines
			return ({ coreId, coreName, serverId, state }) =>
				// A Core keeps listing the instance after an update that failed, whatever is unlinked.
				state === 'upToDate'
					? onEngine({ _tag: 'Core', coreId, name: coreName }, (engine) =>
							engine.UnlinkSharedInstance({ instanceId: serverId }),
						).pipe(Effect.asVoid, explain, Effect.provideContext(context))
					: Effect.fail(
							new ActionFailed({
								reason:
									"The instance's last update is not installed on this server. Retry it or push again, then unlink.",
							}),
						)
		}),
	)
}
