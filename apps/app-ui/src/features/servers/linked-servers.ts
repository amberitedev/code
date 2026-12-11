import {
	core,
	type LinkedInstance,
	type PatchPropertiesFields,
	type Server,
} from '@amberite/contracts/core'
import { instanceSharing } from '@amberite/contracts/engine'
import { Cores, type CoresShape } from '@amberite/client-runtime/cores'
import { followEvents } from '@amberite/client-runtime/follow'
import { Local } from '@amberite/client-runtime/local'
import { wire } from '@amberite/client-runtime/wire'
import { rememberServerNames, ServersTag } from '@amberite/effect-ui/composables/server-queries'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Layer, Schema, Stream } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Query } from 'effect/ui'

import { ListCores } from '../cores/use-cores.ts'

export type LinkedServer = Server & { readonly linked_instance: LinkedInstance }

export interface ServerList {
	readonly servers: ReadonlyArray<Server>
	readonly offline_cores: ReadonlyArray<string>
}

/** How long a burst of server changes is gathered into one fetch of the list. */
const CHANGES_SETTLE = '200 millis'

/** The ids of the account's Cores, each time they change, once they are known. */
const coreIds = ListCores.changes({}).pipe(
	Stream.filter(AsyncResult.isSuccess),
	Stream.map((result) => result.value.map((listed) => listed.id)),
	Stream.changesWith((a, b) => a.join() === b.join()),
)

type ServerEvent =
	| {
			readonly _tag: 'ChangedPower'
			readonly server: string
			readonly state: Server['power_state']
	  }
	| { readonly _tag: 'ChangedServers' }

/**
 * The server events of the Cores with these ids, holding each one's `servers` topic while they are
 * followed. A change of power is passed on as it comes; a burst of server changes settles into one.
 */
const serverEventsOf = (events: CoresShape['events'], ids: ReadonlyArray<string>) => {
	const sockets = ids.map(events)
	const merged = <A>(f: (socket: (typeof sockets)[number]) => Stream.Stream<A>) =>
		Stream.mergeAll(sockets.map(f), { concurrency: 'unbounded' })
	// A change of power alone comes as this event, with no `server_changed`.
	const powers = merged((socket) =>
		Stream.map(socket.on('power_state'), ({ server, state }): ServerEvent => ({
			_tag: 'ChangedPower',
			server,
			state,
		})),
	)
	// PORT: invalidate each changed server's detail query, once the manage pages port it.
	const changes = merged((socket) => socket.on('server_changed')).pipe(
		Stream.debounce(CHANGES_SETTLE),
		Stream.map((): ServerEvent => ({ _tag: 'ChangedServers' })),
	)
	return Stream.unwrap(
		Effect.as(
			Effect.forEach(sockets, (socket) => socket.subscribe({ type: 'servers' }), { discard: true }),
			Stream.merge(powers, changes),
		),
	)
}

/**
 * The Cores' server list, which the Servers page and instances read. Each Core's event socket
 * keeps it current, so it is never polled: a change of power is applied as it comes, and a burst
 * of server changes reads the list again once. It never retries: a Core that is down refuses the
 * connection at once, and `WatchCores` reads it again when its socket is back.
 */
export class ListServers extends Query.StreamService<ListServers>()('servers/ListServers', {
	success: wire<ServerList>(),
	error: ApiCallError,
	tags: [ServersTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(Cores, (cores) => () => {
			const fetch: Effect.Effect<ServerList, ApiCallError> = cores.servers.pipe(
				Effect.tap((list) => Effect.sync(() => rememberServerNames(list))),
			)
			const events = Stream.switchMap(coreIds, (ids) => serverEventsOf(cores.events, ids))
			return followEvents(fetch, events, (list, event) =>
				event._tag === 'ChangedPower'
					? Effect.succeed({
							...list,
							servers: list.servers.map((listed) =>
								listed.server_id === event.server
									? { ...listed, power_state: event.state }
									: listed,
							),
						})
					: fetch,
			)
		}),
	).pipe(Layer.provide(ListCores.layer))
}

/** The account's Cores the App watches, and those whose event socket is not open. */
export interface CoreSockets {
	readonly watched: ReadonlyArray<string>
	readonly closed: ReadonlyArray<string>
}

export const NO_CORE_SOCKETS: CoreSockets = { watched: [], closed: [] }

/** A Core's socket status, and whether it just opened again after it was down. */
const statusOf = (events: CoresShape['events'], coreId: string) =>
	events(coreId).status.pipe(
		// The first status is where the socket is now; the list fetched at start covers it.
		Stream.mapAccum(
			() => ({ first: true, wasDown: false }),
			(seen, open) =>
				[
					{ first: false, wasDown: !seen.first && !open },
					[{ coreId, open, reopened: !seen.first && open && seen.wasDown }],
				] as const,
		),
	)

/**
 * Whether each of the account's Cores has its event socket open, as long as anything watches it.
 * A socket that opens again after it was down reads the server list again.
 */
export class WatchCores extends Query.StreamService<WatchCores>()('servers/WatchCores', {
	success: wire<CoreSockets>(),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) => () =>
				Stream.switchMap(coreIds, (ids) => {
					const statuses = Stream.mergeAll(
						ids.map((id) => statusOf(cores.events, id)),
						{ concurrency: 'unbounded' },
					)
					const refetches = statuses.pipe(
						Stream.filter(({ reopened }) => reopened),
						Stream.debounce(CHANGES_SETTLE),
						// PORT: a reopen lost events, so the old App invalidated every query; only the list is here.
						Stream.tap(() => ListServers.invalidate()),
						Stream.drain,
					)
					const sockets = Stream.scan(
						statuses,
						(): CoreSockets => ({ watched: ids, closed: [] }),
						(current, { coreId, open }): CoreSockets => ({
							watched: ids,
							closed: open
								? current.closed.filter((id) => id !== coreId)
								: current.closed.includes(coreId)
									? current.closed
									: [...current.closed, coreId],
						}),
					)
					return Stream.merge(sockets, refetches)
				}),
		),
	).pipe(Layer.provide(ListCores.layer))
}

/**
 * "Try again" on an unreachable Core: reopens the Cores' sockets now instead of at their next
 * backoff, and reads the server list again.
 */
export class RetryCoreServers extends Command.Service<RetryCoreServers>()(
	'servers/RetryCoreServers',
	{ args: { coreIds: Schema.Array(Schema.String) } },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreIds }) =>
					Effect.gen(function* () {
						for (const id of coreIds)
							yield* Effect.forkDetach(Effect.ignore(cores.events(id).ready()))
						yield* ListServers.invalidate()
					}),
		),
	)
}

/** Whether the Core with this id is offline: its event socket is not open. */
export const isCoreOffline = ({ closed }: CoreSockets, coreId: string) => closed.includes(coreId)

/** Whether every Core is offline: none of the account's Cores has its event socket open. */
export const coreOffline = ({ watched, closed }: CoreSockets) =>
	watched.length > 0 && closed.length === watched.length

/**
 * What to tell the user when a request to a Core fails. The Core's own wording is for the log:
 * no answer means it is off or unreachable, a refusal means it is no longer signed in to the account.
 */
export function coreProblem(cause: unknown): string {
	const status = cause instanceof ApiCallError && cause.status !== 0 ? cause.status : undefined
	if (status === undefined) return 'Check that your Core is running, then try again.'
	if (status === 401 || status === 403)
		return 'Your Core is not signed in to this account. Add it again from Core settings.'
	return 'Your Core ran into a problem. Try again in a moment.'
}

/**
 * The servers that follow an instance, from `ListServers`. Empty when there is no Core or it
 * cannot be reached.
 */
export const linkedServers = (
	list: ServerList | undefined,
	instanceId: string | undefined,
): ReadonlyArray<LinkedServer> =>
	(list?.servers ?? []).filter(
		(server): server is LinkedServer => !!instanceId && server.linked_instance?.id === instanceId,
	)

/** Whether the server's process is up, including while it starts or stops. */
function isServerUp(server: Server) {
	return (
		server.power_state === 'running' ||
		server.power_state === 'starting' ||
		server.power_state === 'stopping'
	)
}

type LinkedServerState = 'running' | 'offline' | 'updating' | 'pending' | 'failed'

/** The one state shown for a linked server. An update in progress wins over power state. */
export function linkedServerState(server: LinkedServer): LinkedServerState {
	const update = server.linked_instance.state
	if (update === 'failed') return 'failed'
	if (update === 'downloading' || update === 'applying' || server.status === 'installing') {
		return 'updating'
	}
	if (update === 'pending' && isServerUp(server)) return 'pending'
	return isServerUp(server) ? 'running' : 'offline'
}

/** Why a running server cannot be joined from the internet, or undefined when it can. */
export function unreachableCause(server: Server) {
	if (server.power_state !== 'running' || server.reachability?.state !== 'unreachable') {
		return undefined
	}
	return server.reachability.title
}

/** Players on a running server, as Core's health check last saw them. */
export function playersOnline(server: Server) {
	return server.players?.length ?? 0
}

/** What `pushInstanceToServer` takes besides the instance and server. */
export interface PushOptions {
	readonly properties?: PatchPropertiesFields | undefined
	readonly restart?: boolean | undefined
}

/**
 * Has a server apply the latest version of the instance's share. The server follows the instance
 * through its share like one more member: its Core reads the version from the backend as its
 * owner, and fetches the files from the pool itself, so nothing is uploaded from here. The first
 * push installs the instance and links the server to it. A running server takes the version when
 * it next stops, unless `restart` is set.
 */
export const pushInstanceToServer = Effect.gen(function* () {
	const local = yield* Local
	const cores = yield* Cores
	return (
		instance: { readonly id: string; readonly name: string },
		serverId: string,
		{ properties, restart }: PushOptions = {},
	) =>
		Effect.gen(function* () {
			const share = yield* local.call(instanceSharing.EnsureSharedInstance, {
				params: { id: instance.id },
			})
			const routes = yield* cores.serverRoutes(serverId)
			const params = { id: serverId }
			if (properties) yield* routes.call(core.ChangeProperties, { params, body: properties })
			yield* routes.call(core.FollowInstance, {
				params,
				body: {
					instance: { id: instance.id, name: instance.name },
					shared_instance_id: share.id,
					restart: restart ?? false,
				},
			})
		})
})

/** `pushInstanceToServer` as a Command. */
export class PushInstanceToServer extends Command.Service<PushInstanceToServer>()(
	'servers/PushInstanceToServer',
	{
		args: {
			instance: Schema.Struct({ id: Schema.String, name: Schema.String }),
			serverId: Schema.String,
			properties: Schema.optional(wire<PatchPropertiesFields>()),
			restart: Schema.optional(Schema.Boolean),
		},
		error: ApiCallError,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			pushInstanceToServer,
			(push) =>
				({ instance, serverId, properties, restart }) =>
					push(instance, serverId, { properties, restart }),
		),
	)
}

/** Whether a server runs something other than the share's latest version. */
export function isServerBehind(server: LinkedServer, sharedInstanceId: string, version: number) {
	const linked = server.linked_instance
	return (
		linked.state === 'failed' ||
		linked.shared_instance_id !== sharedInstanceId ||
		linked.version !== version
	)
}
