import { type CoreClient, Cores } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import {
	JoinedShare,
	accessibleShares,
	PublishPreview,
} from '@amberite/client-runtime/queries/sharing'
import { Server } from '@amberite/contracts/core'
import { MinecraftAccountRequired } from '@amberite/contracts/playing'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'
import { ActionFailed } from '../playing/commands.ts'
import { ensureShared } from './players.ts'
import { isUp, joinAddress } from './servers.ts'

const START_TIMEOUT = '3 minutes'

/** Where a click on Play server led. */
export const PlayOutcome = Schema.TaggedUnion({
	/** The game starts, or the instance still installs: its page shows which. */
	Opened: { instanceId: Schema.String },
	/** This computer has no instance of the server's share yet. */
	NeedsInstall: { share: JoinedShare },
	/** The server's content is newer than the instance's. */
	NeedsUpdate: { instanceId: Schema.String },
})

/** Starts the server if it is down, and answers it once players can join. */
const running = Effect.fn('running')(function* (core: CoreClient, serverId: string) {
	const states = core.WatchServers().pipe(
		Stream.map((servers) => servers.find((server) => server.serverId === serverId)),
		Stream.filter((server) => server !== undefined),
	)
	const now = Option.getOrUndefined(yield* Stream.runHead(states))
	// Starting answers once the server is on its way up, so one that is down after it has failed.
	if (now !== undefined && !isUp(now.power)) yield* core.SetPower({ serverId, action: 'start' })
	const settled = yield* states.pipe(
		Stream.filter((server) => server.power !== 'starting'),
		Stream.runHead,
		Effect.timeoutOrElse({
			duration: START_TIMEOUT,
			orElse: () =>
				Effect.fail(
					new ActionFailed({
						reason:
							'The server is taking too long to start. Check the console before trying again.',
					}),
				),
		}),
	)
	if (Option.isNone(settled) || settled.value.power !== 'running')
		return yield* new ActionFailed({
			reason: 'The server stopped before it was ready. Check the console before trying again.',
		})
	return settled.value
})

const isAccountRequired = Schema.is(MinecraftAccountRequired)

/**
 * Starts the server and joins it from the instance on this computer that follows its share. Its
 * owner's first play shares the server.
 */
export class PlayServer extends Command.Service<PlayServer>()('servers/PlayServer', {
	args: { coreId: Schema.String, server: Server },
	success: PlayOutcome,
	error: Schema.Union([MinecraftAccountRequired, ActionFailed]),
	invalidates: () => [PublishPreview],
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const desktop = yield* Desktop
			const cores = yield* Cores
			return ({ coreId, server }) =>
				Effect.gen(function* () {
					const share = yield* ensureShared(coreId, server)
					const core = yield* cores.client(coreId)
					const up = yield* running(core, server.serverId)
					const instances = yield* Stream.runHead(engine.WatchInstances())
					const instance = Option.getOrElse(instances, () => []).find(
						({ sharedInstance }) => sharedInstance?.id === share,
					)
					if (instance === undefined) {
						// The owner is no member of their server's own share, so their list never has it.
						if (server.linkedInstance === null && server.ownerId !== null)
							return PlayOutcome.cases.NeedsInstall.make({
								share: {
									id: share,
									name: server.name,
									icon: null,
									iconConfig: server.icon?.config ?? null,
									ownerId: server.ownerId,
									owned: true,
								},
							})
						const account = yield* Stream.runHead(desktop.WatchAccount())
						const listed = Option.match(account, {
							onNone: () => undefined,
							onSome: (state) => accessibleShares(state).find(({ id }) => id === share),
						})
						if (listed === undefined)
							return yield* new ActionFailed({
								reason: 'This server is no longer active or has not been shared.',
							})
						return PlayOutcome.cases.NeedsInstall.make({ share: listed })
					}
					const instanceId = instance.id
					if (instance.installStage !== 'installed')
						return PlayOutcome.cases.Opened.make({ instanceId })
					const update = yield* Stream.runHead(
						engine.WatchSharedInstanceUpdatePreview({ instanceId }),
					)
					if (Option.getOrNull(update)?.updateAvailable === true)
						return PlayOutcome.cases.NeedsUpdate.make({ instanceId })
					const address = joinAddress(up)
					if (address === null)
						return yield* new ActionFailed({
							reason: 'This server does not have a connection address yet.',
						})
					yield* engine.EnsureManagedInstanceServer({ instanceId, name: server.name, address })
					yield* desktop.PlayInstance({ instanceId, quickPlay: { _tag: 'Server', address } })
					return PlayOutcome.cases.Opened.make({ instanceId })
				}).pipe(
					Effect.scoped,
					Effect.provideService(Cores, cores),
					Effect.catchCause((cause) => {
						const error = Option.getOrUndefined(Cause.findErrorOption(cause))
						return Effect.fail(
							isAccountRequired(error) ? error : new ActionFailed({ reason: causeMessage(cause) }),
						)
					}),
				)
		}),
	)
}
