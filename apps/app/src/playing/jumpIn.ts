import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import type { Instance } from '@amberite/contracts/engine'
import { ProtocolVersion, ServerStatus } from '@amberite/contracts/engine'
import { RecentWorld } from '@amberite/contracts/playing'
import { FileUrls } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Query } from 'effect/ui'

import { ActionFailed } from './commands.ts'

const MAX_ITEMS = 5
const MAX_NEVER_PLAYED = 3

export const RecentWithIcon = Schema.Struct({
	...RecentWorld.fields,
	iconUrl: Schema.NullOr(Schema.String),
})
export type RecentWithIcon = typeof RecentWithIcon.Type

/** The worlds and servers played lately, with their icons as URLs the page can load, after each play. */
export class RecentWorlds extends Query.StreamService<RecentWorlds>()('playing/RecentWorlds', {
	success: Schema.Array(RecentWithIcon),
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const urls = yield* FileUrls.FileUrls
			return () =>
				desktop.WatchRecentWorlds({ limit: MAX_ITEMS }).pipe(
					Stream.map((recent) =>
						recent.map((each) => ({
							...each,
							iconUrl:
								each.world.icon === null || /^(https?|data):/.test(each.world.icon)
									? each.world.icon
									: urls.url(each.world.icon),
						})),
					),
					Stream.tapError((error) => Effect.logWarning('Lost the recent worlds', error)),
					// Retries forever, so the error never reaches the entry.
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				)
		}),
	)
}

/** What a server answers a ping from an instance with; `status` is null while it is offline. */
export class JumpServer extends Query.Service<JumpServer>()('playing/JumpServer', {
	args: { instanceId: Schema.String, address: Schema.String },
	success: Schema.Struct({
		status: Schema.NullOr(ServerStatus),
		protocol: Schema.NullOr(ProtocolVersion),
	}),
	staleTime: '1 minute',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId, address }) =>
					Effect.gen(function* () {
						const protocol = yield* engine
							.GetInstanceProtocolVersion({ instanceId })
							.pipe(Effect.orElseSucceed(() => null))
						const status = yield* engine
							.GetServerStatus({ address, protocolVersion: protocol })
							.pipe(Effect.orElseSucceed(() => null))
						return { status, protocol }
					}),
		),
	)
}
export type JumpServerState = typeof JumpServer.success.Type

/** Pings a server again. */
export class RefreshJumpServer extends Command.Service<RefreshJumpServer>()(
	'playing/RefreshJumpServer',
	{
		args: { instanceId: Schema.String, address: Schema.String },
		invalidates: (args) => [JumpServer.entry(args)],
	},
) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}

/** Leaves the world or server out of Jump in from now on. */
export class HideFromHome extends Command.Service<HideFromHome>()('playing/HideFromHome', {
	args: { recent: RecentWorld },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ recent: { instanceId, world } }) =>
					engine
						.SetWorldDisplayStatus({
							instanceId,
							...(world.kind._tag === 'Singleplayer'
								? { worldType: 'singleplayer', worldId: world.kind.path }
								: { worldType: 'server', worldId: world.kind.address }),
							displayStatus: 'hidden',
						})
						.pipe(Effect.mapError((error) => new ActionFailed({ reason: error.message }))),
		),
	)
}

/** Whether the server speaks another protocol than the instance's Minecraft. */
export const isIncompatible = ({ status, protocol }: JumpServerState) =>
	status?.version != null &&
	status.version.protocol !== 0 &&
	protocol !== null &&
	(status.version.protocol !== protocol.version || status.version.legacy !== protocol.legacy)

/** The first Minecraft versions that open straight into a server and into a world. */
const FIRST_QUICK_PLAY = { Server: 'a1.0.5_01', Singleplayer: '23w14a' } as const

/** Whether this Minecraft version opens straight into the world. True while it is not known. */
export const canQuickPlay = (
	newestFirst: ReadonlyArray<string>,
	gameVersion: string,
	kind: RecentWorld['world']['kind']['_tag'],
) => {
	const own = newestFirst.indexOf(gameVersion)
	const first = newestFirst.indexOf(FIRST_QUICK_PLAY[kind])
	return own === -1 || first === -1 || own <= first
}

export type JumpItem =
	| { readonly _tag: 'World'; readonly instance: Instance; readonly recent: RecentWithIcon }
	| { readonly _tag: 'Instance'; readonly instance: Instance }

/**
 * What Jump in offers, newest first: each instance as its latest world when that was played
 * after the instance itself, else as the instance. Few never-played instances make the cut.
 */
export const jumpItems = (
	recent: ReadonlyArray<RecentWithIcon>,
	instances: ReadonlyArray<Instance>,
): ReadonlyArray<JumpItem> => {
	let fresh = 0
	return instances
		.flatMap((instance): ReadonlyArray<{ readonly at: number; readonly item: JumpItem }> => {
			const worlds = recent.flatMap((each) =>
				each.instanceId === instance.id && each.world.lastPlayed !== null
					? [{ at: each.world.lastPlayed.epochMilliseconds, recent: each }]
					: [],
			)
			const latest = worlds.toSorted((a, b) => b.at - a.at)
			const played = instance.lastPlayed?.epochMilliseconds
			const own =
				latest[0] === undefined || (played !== undefined && played > latest[0].at)
					? [
							{
								at: played ?? instance.created.epochMilliseconds,
								item: { _tag: 'Instance' as const, instance },
							},
						]
					: []
			return [
				...own,
				// The instance stands in for its latest world.
				...latest.slice(own.length).map(({ at, recent }) => ({
					at,
					item: { _tag: 'World' as const, instance, recent },
				})),
			]
		})
		.toSorted((a, b) => b.at - a.at)
		.map(({ item }) => item)
		.filter((item) => {
			if (item._tag !== 'Instance' || item.instance.lastPlayed !== null) return true
			fresh += 1
			return fresh <= MAX_NEVER_PLAYED
		})
		.slice(0, MAX_ITEMS)
}

/** How many items show: what the user dragged to, but at least one full row. */
export const jumpRange = (items: number, columns: number, kept: number | undefined) => {
	const min = Math.min(columns, items)
	return { min, max: items, shown: Math.max(min, Math.min(kept ?? items, items)) }
}

/** The number of items `rows` rows further than `from`, which may be out of range. */
export const jumpTarget = (from: number, rows: number, columns: number) =>
	rows < 0 ? (Math.ceil(from / columns) + rows) * columns : from + rows * columns
