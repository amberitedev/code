import { ListedCore } from '@amberite/contracts/backend'
import { ActivityPage, BackupsQueue, Server } from '@amberite/contracts/core'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import { Backend } from './backend.ts'
import { Cores } from './core.ts'
import { CoreOffline } from './instances.ts'

/** The most console lines a screen keeps. The Core replays its last 200 on subscribe. */
const CONSOLE_LINES = 1000

/** The backend did not answer with the account's Cores. */
export class CoresUnlisted extends Schema.TaggedError<CoresUnlisted>()('CoresUnlisted', {}) {}

/** A server's feed ended or was refused, such as for a server deleted elsewhere. */
export class ServerFeedLost extends Schema.TaggedError<ServerFeedLost>()('ServerFeedLost', {
	message: Schema.String,
}) {}

/** The account's Cores, as the backend lists them. */
export class AccountCores extends Query.Service<AccountCores>()('servers/AccountCores', {
	args: {},
	success: Schema.Array(ListedCore),
	error: CoresUnlisted,
	staleTime: '1 minute',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) => () => backend.ListCores().pipe(Effect.mapError(() => new CoresUnlisted())),
		),
	)
}

/**
 * A Core's servers, whole, after each change: power, players, renames and installs. Saved, so a
 * Core that is off still lists its servers as last seen.
 */
export class CoreServers extends Query.StreamService<CoreServers>()('servers/CoreServers', {
	args: { coreId: Schema.String },
	success: Schema.Array(Server),
	error: CoreOffline,
	persist: true,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId }: { readonly coreId: string }) =>
					Stream.unwrap(Effect.map(cores.client(coreId), (core) => core.WatchServers())).pipe(
						Stream.concat(Stream.fail(new CoreOffline({ coreId }))),
						Stream.catchCause((cause) =>
							Stream.fromEffect(
								Effect.andThen(
									Effect.logWarning(`Lost the servers of Core ${coreId}`, cause),
									Effect.fail(new CoreOffline({ coreId })),
								),
							),
						),
					),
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
						Stream.mapAccum(
							(): ReadonlyArray<string> => [],
							(lines, line) => {
								const next = [...lines, line].slice(-CONSOLE_LINES)
								return [next, [next]] as const
							},
						),
					),
		),
	)
}

/** What people did on a server, newest first. */
export class ServerActivity extends Query.Service<ServerActivity>()('servers/ServerActivity', {
	args: { coreId: Schema.String, serverId: Schema.String },
	success: ActivityPage,
	error: ServerFeedLost,
	staleTime: '10 seconds',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId }: { readonly coreId: string; readonly serverId: string }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) =>
							core.ListActivity({
								serverId,
								users: null,
								actions: null,
								limit: 100,
								offset: null,
								order: null,
								from: null,
								to: null,
							}),
						),
					).pipe(Effect.mapError(lost)),
		),
	)
}

/**
 * The headers of a dangerous call on the Core `coreId`: a ticket the backend issues for it, which
 * proves the account again. Each ticket serves one call.
 */
export const dangerous = Effect.fn('servers.dangerous')(function* (coreId: string) {
	const backend = yield* Backend
	const { ticket } = yield* backend.IssueTicket({ id: coreId })
	return { headers: { 'x-amberite-ticket': ticket } }
})
