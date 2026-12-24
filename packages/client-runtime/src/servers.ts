import {
	ActivityPage,
	BackupsQueue,
	Health,
	PlayerLists,
	Server,
	StorageStatus,
	TICKET_HEADER,
} from '@amberite/contracts/core'
import { SessionEnded, WorkflowRun } from '@amberite/contracts/engine'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import { Backend } from './backend.ts'
import { coreKeys, Cores, Reach } from './core.ts'
import { CoreOffline } from './instances.ts'

/** The console lines shown, and the `seq` of the last. */
type Shown = { readonly lines: ReadonlyArray<string>; readonly last: number }

/** The most console lines a screen keeps. The Core replays its last 200 on subscribe. */
const CONSOLE_LINES = 1000

/** The backend did not answer with the account's Cores. */
/** A server's feed ended or was refused, such as for a server deleted elsewhere. */
export class ServerFeedLost extends Schema.TaggedError<ServerFeedLost>()('ServerFeedLost', {
	message: Schema.String,
}) {}

/**
 * A Core's servers, whole, after each change: power, players, renames and installs. Saved, so a
 * Core that is off still lists its servers as last seen.
 */
export class CoreServers extends Query.StreamService<CoreServers>()('servers/CoreServers', {
	args: { coreId: Schema.String },
	reactivityKeys: ({ coreId }) => coreKeys(coreId),
	success: Schema.Array(Server),
	error: Schema.Union([CoreOffline, SessionEnded]),
	persist: true,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId }: { readonly coreId: string }) =>
					Stream.unwrap(Effect.map(cores.client(coreId), (core) => core.WatchServers())).pipe(
						Stream.concat(Stream.fail(new CoreOffline({ coreId }))),
						Stream.catchCause((cause): Stream.Stream<never, CoreOffline | SessionEnded> => {
							const error = Cause.findError(cause)
							// Signing in again was tried already, so the Core said no twice.
							if (Result.isSuccess(error) && error.success._tag === 'SessionEnded')
								return Stream.fail(error.success)
							return Stream.fromEffect(
								Effect.andThen(
									Effect.logWarning(`Lost the servers of Core ${coreId}`, cause),
									Effect.fail(new CoreOffline({ coreId })),
								),
							)
						}),
					),
		),
	)
}

/**
 * How a Core is reached now. Watched, the Core goes on reconnecting until it is, unless it is not
 * on the account.
 */
export class CoreReachable extends Query.StreamService<CoreReachable>()('servers/CoreReachable', {
	args: { coreId: Schema.String },
	reactivityKeys: ({ coreId }) => coreKeys(coreId),
	success: Reach,
	// Kept, it goes on reconnecting to a Core no page shows. Enough to go from one page to another.
	idleTimeToLive: '5 seconds',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId }: { readonly coreId: string }) =>
					cores.reachable(coreId),
		),
	)
}

const lost = (error: unknown) =>
	new ServerFeedLost({
		message:
			typeof error === 'object' && error !== null && 'message' in error
				? String(error.message)
				: 'The Core stopped answering.',
	})

/** A server's backups, its schedule and what is queued, after each change. */
export class ServerBackups extends Query.StreamService<ServerBackups>()('servers/ServerBackups', {
	args: { coreId: Schema.String, serverId: Schema.String },
	reactivityKeys: ({ coreId }) => coreKeys(coreId),
	success: BackupsQueue,
	error: ServerFeedLost,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId }: { readonly coreId: string; readonly serverId: string }) =>
					Stream.unwrap(
						Effect.map(cores.client(coreId), (core) => core.WatchBackups({ serverId })),
					).pipe(Stream.mapError(lost)),
		),
	)
}

/** A server's console: the lines it kept, then each new one, the newest last. */
export class ServerConsole extends Query.StreamService<ServerConsole>()('servers/ServerConsole', {
	args: { coreId: Schema.String, serverId: Schema.String },
	reactivityKeys: ({ coreId }) => coreKeys(coreId),
	success: Schema.Array(Schema.String),
	error: ServerFeedLost,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId }: { readonly coreId: string; readonly serverId: string }) =>
					Stream.unwrap(
						Effect.map(cores.client(coreId), (core) => core.WatchConsole({ serverId })),
					).pipe(
						Stream.mapError(lost),
						// Starts empty, so a server with nothing logged yet shows an empty console. A
						// stream made again after a new sign-in replays lines already shown; `seq` skips them.
						Stream.scan(
							(): Shown => ({ lines: [], last: -1 }),
							(shown, line): Shown =>
								line.seq <= shown.last
									? shown
									: { lines: [...shown.lines, line.text].slice(-CONSOLE_LINES), last: line.seq },
						),
						Stream.changes,
						Stream.map(({ lines }) => lines),
					),
		),
	)
}

/** A server's installs that have not finished: running, or failed and waiting to be cancelled. */
export class ServerInstalls extends Query.StreamService<ServerInstalls>()(
	'servers/ServerInstalls',
	{
		args: { coreId: Schema.String, serverId: Schema.String },
		reactivityKeys: ({ coreId }) => coreKeys(coreId),
		success: Schema.Array(WorkflowRun),
		error: ServerFeedLost,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId }: { readonly coreId: string; readonly serverId: string }) =>
					// A server is an instance of the Core's engine, under the same id.
					Stream.unwrap(Effect.map(cores.client(coreId), (core) => core.WatchWorkflows())).pipe(
						Stream.map((runs) => runs.filter((run) => run.instanceId === serverId)),
						Stream.mapError(lost),
					),
		),
	)
}

const ActivityArgs = Schema.Struct({
	coreId: Schema.String,
	serverId: Schema.String,
	actions: Schema.NullOr(Schema.Array(Schema.String)),
	users: Schema.NullOr(Schema.Array(Schema.String)),
})

/** What people did on a server, newest first, 50 at a time. `actions` and `users` narrow it; null means all. */
export class ServerActivity extends Query.InfiniteService<ServerActivity>()(
	'servers/ServerActivity',
	{
		args: ActivityArgs.fields,
		reactivityKeys: ({ coreId }) => coreKeys(coreId),
		page: ActivityPage,
		items: (page) => page.entries,
		key: (entry) => String(entry.id),
		error: ServerFeedLost,
		cursor: Schema.Number,
		next: (page) => Option.fromNullishOr(page.nextOffset),
		staleTime: '10 seconds',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) => (args: typeof ActivityArgs.Type, offset: Option.Option<number>) =>
				Effect.scoped(
					Effect.flatMap(cores.client(args.coreId), (core) =>
						core.ListActivity({
							serverId: args.serverId,
							users: args.users,
							actions: args.actions,
							limit: null,
							offset: Option.getOrNull(offset),
							order: null,
							from: null,
							to: null,
						}),
					),
				).pipe(Effect.mapError(lost)),
		),
	)
}

/** A server's whitelist and bans. */
export class ServerPlayerLists extends Query.Service<ServerPlayerLists>()(
	'servers/ServerPlayerLists',
	{
		args: { coreId: Schema.String, serverId: Schema.String },
		reactivityKeys: ({ coreId }) => coreKeys(coreId),
		success: PlayerLists,
		error: ServerFeedLost,
		staleTime: '10 seconds',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId }: { readonly coreId: string; readonly serverId: string }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) => core.GetPlayerLists({ serverId })),
					).pipe(Effect.mapError(lost)),
		),
	)
}

/** What a Core says of itself to anyone: its version and the protocol it speaks. */
export class CoreHealth extends Query.Service<CoreHealth>()('servers/CoreHealth', {
	args: { coreId: Schema.String },
	reactivityKeys: ({ coreId }) => coreKeys(coreId),
	success: Health,
	error: ServerFeedLost,
	staleTime: '30 seconds',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId }: { readonly coreId: string }) =>
					Effect.scoped(Effect.flatMap(cores.client(coreId), (core) => core.CheckHealth())).pipe(
						Effect.mapError(lost),
					),
		),
	)
}

/** What a Core lends the pool's shares and what it holds now. */
export class CoreStorage extends Query.Service<CoreStorage>()('servers/CoreStorage', {
	args: { coreId: Schema.String },
	reactivityKeys: ({ coreId }) => coreKeys(coreId),
	success: StorageStatus,
	error: ServerFeedLost,
	staleTime: '30 seconds',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId }: { readonly coreId: string }) =>
					Effect.scoped(Effect.flatMap(cores.client(coreId), (core) => core.GetStorage())).pipe(
						Effect.mapError(lost),
					),
		),
	)
}

/**
 * The headers of a dangerous call on the Core `coreId`: a ticket the backend issues for it, which
 * proves the account again. Each ticket serves one call.
 */
export const dangerous = Effect.fn('servers.dangerous')(function* (coreId: string) {
	const backend = yield* Backend
	const { ticket } = yield* backend.ReachCore({ id: coreId, dialer: null })
	return { headers: { [TICKET_HEADER]: ticket } }
})
