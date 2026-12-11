import { type CoreRoute, localAccounts, pairedCores } from '@amberite/contracts/app'
import { cores as coreList, type ListedCore } from '@amberite/contracts/backend'
import {
	type ClientMessage,
	type CoreEvent,
	type CoreSession,
	core as coreRoutes,
	type Health,
	type Server,
	TICKET_HEADER,
	type Topic,
} from '@amberite/contracts/core'
import type { EngineEvent } from '@amberite/contracts/engine'
import { type Endpoint, PROTOCOL_VERSION } from '@amberite/contracts/protocol'
import { ApiCallError } from '@amberite/shared/errors'
import { Clock, Context, Deferred, Effect, Layer, Result, type Scope } from 'effect'

import { Backend, platformFetch } from './backend.ts'
import {
	answered,
	type ContractClient,
	type Fetch,
	fetchWithProgress,
	type Input,
	type LocationOf,
	makeClient,
	target,
	trimBase,
	type Transport,
} from './contract.ts'
import { EventSocket, type Events, makeEvents, READY_MS } from './events.ts'
import { Local } from './local.ts'

/** What a Core's event socket sends: its own events and its engine's. */
export type CoreStreamEvent = CoreEvent | EngineEvent

/** How long a Core call waits for its answer: a Core answers its own routes within 30 seconds. */
const CORE_TIMEOUT_MS = 35_000
/** How long the Core list is kept after an unreachable Core last caused it to be fetched again. */
const FAILURE_REFETCH_MS = 60_000
/**
 * How long a Core the backend could not introduce this device to is left alone: this long after
 * the first failure and twice as long after each next one, up to `MAX_INTRODUCE_WAIT_MS`. Every
 * try is a request the backend pays for.
 */
const FIRST_INTRODUCE_WAIT_MS = 15_000
const MAX_INTRODUCE_WAIT_MS = 10 * 60_000

/** Every protocol version keeps these, so an outdated Core can still be checked and updated. */
const STABLE = new Set<Endpoint>([coreRoutes.CheckHealth, coreRoutes.InstallUpdate])

/** A Core speaks another protocol version than this App. `description` says which to update. */
export class ProtocolMismatch extends ApiCallError {
	/** The side that is too old. */
	readonly side: 'core' | 'app'

	constructor(side: 'core' | 'app') {
		super({
			status: 0,
			code: 'unsupported',
			description:
				side === 'app'
					? 'This Core is newer than this App. Update Amberite.'
					: 'This Core is out of date. Update this Core.',
		})
		this.side = side
	}
}

/** How a Core's `health` differs from `ours`, if it does. */
export function protocolMismatch(
	health: Pick<Health, 'protocol'>,
	ours: number = PROTOCOL_VERSION,
): ProtocolMismatch | null {
	const theirs = health.protocol
	if (theirs === ours) return null
	return new ProtocolMismatch(theirs < ours ? 'core' : 'app')
}

/** Where requests to a Core go (`base`), and how the Core is reached, null while it is not. */
type Route = Pick<CoreRoute, 'base' | 'reached'>

export interface CoresShape {
	/**
	 * Fetch the account's Cores from the backend and start connecting to each. Requests to a Core
	 * wait for its own connection only.
	 */
	readonly list: Effect.Effect<ReadonlyArray<ListedCore>, ApiCallError>
	/**
	 * A listed Core's routes. A dangerous call carries a fresh ticket; a call answered 401
	 * `invalid_credentials` signs in once and is sent again; one answered `core_offline` connects
	 * again and is sent again. Fails with `ProtocolMismatch` when the Core speaks another protocol.
	 */
	readonly routes: (coreId: string) => ContractClient
	/** A listed Core's events on its one socket, for the topics held. */
	readonly events: (coreId: string) => Events<CoreStreamEvent, Topic>
	/** The listed Core with this id. */
	readonly find: (coreId: string) => Effect.Effect<ListedCore, ApiCallError>
	/** The listed Core that has `serverId`. `not_found` when no Core that answers has it. */
	readonly coreOf: (serverId: string) => Effect.Effect<ListedCore, ApiCallError>
	/** The routes of the Core that has `serverId`. */
	readonly serverRoutes: (serverId: string) => Effect.Effect<ContractClient, ApiCallError>
	/**
	 * The servers of every listed Core as one list. A Core that cannot be reached is named in
	 * `offline_cores`; when none can be reached this fails. A Core that did not answer makes the next
	 * call fetch the list again, at most once every `FAILURE_REFETCH_MS`.
	 */
	readonly servers: Effect.Effect<{ servers: Server[]; offline_cores: string[] }, ApiCallError>
	/** The base URL requests to a listed Core go to. */
	readonly url: (coreId: string) => Effect.Effect<string, ApiCallError>
	/** Connect again to a Core answering `core_offline`. True when it is reached now. */
	readonly reconnect: (coreId: string) => Effect.Effect<boolean, ApiCallError>
	/** A ticket for `coreId`, which only its owner gets. */
	readonly ticket: (coreId: string) => Effect.Effect<string, ApiCallError>
	/** Sign in to `core` unless this device already holds a session there. */
	readonly ensureSession: (core: ListedCore) => Effect.Effect<void, ApiCallError>
	/**
	 * Sign this device in to `core` with a fresh ticket, replacing any session it held. The App
	 * keeps the session and adds it to every request to the Core; the page never sees it.
	 */
	readonly signIn: (core: ListedCore) => Effect.Effect<CoreSession, ApiCallError>
	/** Sign this device out of the Core, and forget its session even when the Core is off. */
	readonly signOut: (coreId: string) => Effect.Effect<void, ApiCallError>
	/**
	 * Take a Core off the account: the Core is told first, then the backend forgets it. A Core that
	 * cannot be told learns on its next call to the backend.
	 */
	readonly revoke: (core: ListedCore) => Effect.Effect<void, ApiCallError>
	/**
	 * Run a long op on a Core: `start` sends its route with a new op id. Succeeds once the op ends on
	 * the Core's socket, and fails with its error. Fails with `network_error`, without starting, when
	 * the socket cannot open, and once started, when it drops and stays down for `READY_MS`.
	 */
	readonly op: (
		coreId: string,
		start: (op: string) => Effect.Effect<unknown, ApiCallError>,
	) => Effect.Effect<void, ApiCallError>
	/**
	 * The URL of a Core route to download from, for a save that cannot send the session itself: the
	 * App's Core proxy adds it. Signs in again first when the session ended.
	 */
	readonly downloadUrl: <E extends Endpoint>(
		coreId: string,
		endpoint: E,
		location: LocationOf<E>,
	) => Effect.Effect<string, ApiCallError>
	/**
	 * Where this App joins a server: at the Core's own address and the game port when the Core is
	 * reached on this network, else where players join from the internet.
	 */
	readonly joinNet: (server: Pick<Server, 'server_id' | 'net'>) => Server['net']
}

/**
 * The account's own Cores. The backend keeps the list and introduces this device to each Core;
 * calls then go to a Core through the App's Core proxy, which adds this device's session there.
 * Several Cores are treated as one: their servers form one list, and a request for a server goes
 * to the Core that has it. A Core is never contacted before it is listed.
 */
export class Cores extends Context.Service<Cores, CoresShape>()('client-runtime/Cores') {
	static readonly layer = Layer.effect(
		Cores,
		Effect.gen(function* () {
			return yield* makeCores({
				backend: yield* Backend,
				local: yield* Local,
				fetch: platformFetch,
			})
		}),
	)
}

/**
 * Work every caller of `key` shares while it runs. It runs in `scope`, so interrupting a caller
 * leaves it running for the others. With `keep`, a success is kept for later callers.
 */
const sharing = (scope: Scope.Scope) => {
	const start = <A>(
		pending: Map<string, Deferred.Deferred<A, ApiCallError>>,
		key: string,
		work: Effect.Effect<A, ApiCallError>,
		keep = false,
	) =>
		Effect.suspend(() => {
			const deferred = Deferred.makeUnsafe<A, ApiCallError>()
			pending.set(key, deferred)
			return work.pipe(
				Effect.exit,
				Effect.flatMap((exit) => {
					if ((!keep || exit._tag === 'Failure') && pending.get(key) === deferred)
						pending.delete(key)
					return Deferred.done(deferred, exit)
				}),
				Effect.forkIn(scope),
				Effect.andThen(Deferred.await(deferred)),
			)
		})
	const join = <A>(
		pending: Map<string, Deferred.Deferred<A, ApiCallError>>,
		key: string,
		work: Effect.Effect<A, ApiCallError>,
		keep = false,
	) =>
		Effect.suspend(() => {
			const known = pending.get(key)
			return known ? Deferred.await(known) : start(pending, key, work, keep)
		})
	return { start, join }
}

export const makeCores = (deps: { backend: ContractClient; local: ContractClient; fetch: Fetch }) =>
	Effect.gen(function* () {
		const { backend, local } = deps
		const scope = yield* Effect.scope
		const { start, join } = sharing(scope)

		/** The list, under the key `''`. Dropped to be fetched again. */
		const listing = new Map<string, Deferred.Deferred<ReadonlyArray<ListedCore>, ApiCallError>>()
		/** When the list was last dropped because a Core did not answer. */
		let droppedAfterFailureAt = Number.NEGATIVE_INFINITY
		let listed: ReadonlyArray<ListedCore> = []
		const routes = new Map<string, Route>()
		/** Each Core's connection started by the last list, settled once made or failed. */
		let routing = new Map<string, Deferred.Deferred<void>>()
		/** Server id to the id of the Core that has it. */
		const serverCores = new Map<string, string>()
		const signingIn = new Map<string, Deferred.Deferred<CoreSession, ApiCallError>>()
		const connecting = new Map<string, Deferred.Deferred<Route, ApiCallError>>()
		/** Passed protocol checks, by Core id. */
		const checks = new Map<string, Deferred.Deferred<void, ApiCallError>>()
		/** Cores the backend could not introduce: how often in a row, and when it is asked again. */
		const unreached = new Map<string, { failures: number; retryAt: number }>()
		const sockets = new Map<string, EventSocket<CoreStreamEvent, Topic>>()
		yield* Effect.addFinalizer(() =>
			Effect.sync(() => {
				for (const socket of sockets.values()) socket.close()
			}),
		)

		/** The account signed in. A Core session belongs to one account and one Core. */
		const account = local
			.call(localAccounts.getActiveModrinthAccount)
			.pipe(
				Effect.flatMap((credentials) =>
					credentials
						? Effect.succeed(credentials.user_id)
						: Effect.fail(ApiCallError.of(0, 'not_logged_in', 'Sign in to use a Core')),
				),
			)

		const list = start(
			listing,
			'',
			Effect.gen(function* () {
				const found = yield* backend.call(coreList.ListCores)
				const next = new Map<string, Deferred.Deferred<void>>()
				for (const core of found) {
					const settled = Deferred.makeUnsafe<void>()
					next.set(core.id, settled)
					yield* route(core).pipe(
						Effect.tap((made) => Effect.sync(() => routes.set(core.id, made))),
						Effect.ignore,
						Effect.andThen(Deferred.succeed(settled, undefined)),
						Effect.forkIn(scope),
					)
				}
				routing = next
				listed = found
				return found
			}),
			true,
		)
		const known = Effect.suspend(() => {
			const current = listing.get('')
			return current ? Deferred.await(current) : list
		})

		const find = (coreId: string) =>
			Effect.flatMap(known, (cores) => {
				const core = cores.find((candidate) => candidate.id === coreId)
				return core
					? Effect.succeed(core)
					: Effect.fail(ApiCallError.of(404, 'not_found', 'This Core is not listed'))
			})

		const connectCore = (core: ListedCore, fingerprint: string, introduced: string[] | null) =>
			Effect.flatMap(account, (account) =>
				local.call(pairedCores.connectCore, {
					body: { core_id: core.id, account, address: core.address, fingerprint, introduced },
				}),
			)

		/**
		 * A Core on this computer's network answers at its own address, with the backend left out.
		 * Any other answers only devices the backend introduced: the App says what to introduce, the
		 * backend passes it to the Core and answers where the Core is, and the App connects there.
		 */
		const connect = (core: ListedCore) =>
			Effect.gen(function* () {
				const fingerprint = core.cert_fingerprint
				if (!fingerprint) return { base: core.address, reached: null } satisfies Route
				let made = yield* connectCore(core, fingerprint, null)
				const waiting = unreached.get(core.id)
				// Only the backend's part waits: dialing a Core on this network costs it nothing.
				const mayAsk = !waiting || (yield* Clock.currentTimeMillis) >= waiting.retryAt
				const dialer = !made.reached && mayAsk ? made.dialer : null
				if (dialer) {
					const listener = yield* backend
						.call(coreList.Introduce, { params: { id: core.id }, body: dialer })
						.pipe(Effect.orElseSucceed(() => null))
					if (listener) made = yield* connectCore(core, fingerprint, listener.candidates)
				}
				if (made.reached) unreached.delete(core.id)
				else if (dialer) {
					const failures = (waiting?.failures ?? 0) + 1
					const wait = Math.min(
						FIRST_INTRODUCE_WAIT_MS * 2 ** (failures - 1),
						MAX_INTRODUCE_WAIT_MS,
					)
					unreached.set(core.id, { failures, retryAt: (yield* Clock.currentTimeMillis) + wait })
				}
				return { base: made.base, reached: made.reached } satisfies Route
			})

		const route = (core: ListedCore) => join(connecting, core.id, connect(core))

		const url = (coreId: string) =>
			Effect.gen(function* () {
				const core = yield* find(coreId)
				const settled = routing.get(core.id)
				if (settled) yield* Deferred.await(settled)
				return routes.get(core.id)?.base ?? core.address
			})

		const reconnect = (coreId: string) =>
			Effect.gen(function* () {
				const made = yield* route(yield* find(coreId))
				routes.set(coreId, made)
				return made.reached !== null
			})

		const ticket = (coreId: string) =>
			backend
				.call(coreList.IssueTicket, { params: { id: coreId } })
				.pipe(Effect.map(({ ticket }) => ticket))

		const signIn = (core: ListedCore) =>
			join(
				signingIn,
				core.id,
				Effect.gen(function* () {
					const fingerprint = core.cert_fingerprint
					if (!fingerprint)
						return yield* ApiCallError.of(400, 'unsupported', 'This Core does not serve HTTPS yet')
					const issued = yield* ticket(core.id)
					const send = Effect.flatMap(account, (account) =>
						local.call(pairedCores.signInToCore, {
							body: { core_id: core.id, account, fingerprint, ticket: issued },
						}),
					)
					return yield* send.pipe(
						// Nothing reached a Core the App had no connection to, so the ticket is unused.
						Effect.catchIf(
							(error) => error.code === 'core_offline',
							(error) =>
								Effect.flatMap(reconnect(core.id), (reached) =>
									reached ? send : Effect.fail(error),
								),
						),
					)
				}),
			)

		const signOut = (coreId: string) =>
			Effect.flatMap(account, (account) =>
				local.call(pairedCores.signOutOfCore, { query: { core_id: coreId, account } }),
			)

		const ensureSession = (core: ListedCore) =>
			Effect.gen(function* () {
				const account_ = yield* account
				const held = yield* local.call(pairedCores.checkCoreSession, {
					query: { core_id: core.id, account: account_ },
				})
				if (!held) yield* signIn(core)
			})

		/** How a Core's routes are reached: at the base `url` gives, where the App adds the session. */
		const sessionTransport = (coreId: string): Transport => ({
			base: url(coreId),
			// A Core answers an untimed route only once its work is done, which can take any time.
			timeout: (endpoint) => (endpoint.untimed ? undefined : CORE_TIMEOUT_MS),
			headers: (endpoint) =>
				endpoint.dangerous
					? Effect.map(ticket(coreId), (issued) => ({ [TICKET_HEADER]: issued }))
					: Effect.succeed({}),
			// Only the page's own XMLHttpRequest reports an upload's progress.
			fetch: (input, init) =>
				init.onUploadProgress ? fetchWithProgress(input, init) : deps.fetch(input, init),
			// The Core checks the session before the ticket, so a resent call's ticket is still unused.
			resend: (send) =>
				Effect.gen(function* () {
					let response = yield* send
					if (
						(yield* read(() => answered(response, 503, 'core_offline'))) &&
						(yield* reconnect(coreId))
					)
						response = yield* send
					if (!(yield* read(() => answered(response, 401, 'invalid_credentials')))) return response
					yield* signIn(yield* find(coreId))
					return yield* send
				}),
		})

		const routesOf = (coreId: string): ContractClient => {
			const transport = sessionTransport(coreId)
			const health = makeClient(transport).call(coreRoutes.CheckHealth)
			// A failed check runs again on the next call, after the Core may have been updated.
			const compatible = join(
				checks,
				coreId,
				Effect.flatMap(health, (answer) => {
					const mismatch = protocolMismatch(answer)
					return mismatch ? Effect.fail(mismatch) : Effect.void
				}),
				true,
			)
			return makeClient({
				...transport,
				headers: (endpoint) =>
					STABLE.has(endpoint)
						? transport.headers(endpoint)
						: Effect.andThen(compatible, transport.headers(endpoint)),
			})
		}

		const socketOf = (coreId: string) => {
			const known = sockets.get(coreId)
			if (known) return known
			const socket = new EventSocket<CoreStreamEvent, Topic>({
				url: Effect.map(
					url(coreId),
					(base) => `${trimBase(base.replace(/^http/, 'ws'))}${coreRoutes.EventSocket.path}`,
				),
				message: (topic, subscribe): ClientMessage => ({
					type: subscribe ? 'subscribe' : 'unsubscribe',
					topic,
				}),
				// The socket cannot sign in again itself: a call does, once its session ended.
				beforeReopen: routesOf(coreId).call(coreRoutes.GetPairing),
			})
			sockets.set(coreId, socket)
			return socket
		}

		const servers = Effect.gen(function* () {
			const cores = yield* known
			const results = yield* Effect.forEach(
				cores,
				(core) => Effect.result(routesOf(core.id).call(coreRoutes.ListServers)),
				{ concurrency: 'unbounded' },
			)
			const merged = { servers: [] as Server[], offline_cores: [] as string[] }
			let failure: ApiCallError | undefined
			for (const [index, result] of results.entries()) {
				const core = cores[index]
				if (!core) continue
				if (Result.isFailure(result)) {
					failure ??= result.failure
					merged.offline_cores.push(core.id)
					continue
				}
				for (const server of result.success) {
					serverCores.set(server.server_id, core.id)
					merged.servers.push(server)
				}
			}
			const now = yield* Clock.currentTimeMillis
			// A Core that did not answer may have changed its certificate: ask the backend again.
			if (failure && now - droppedAfterFailureAt >= FAILURE_REFETCH_MS) {
				droppedAfterFailureAt = now
				listing.delete('')
			}
			if (failure && merged.offline_cores.length === cores.length) return yield* failure
			return merged
		})

		const coreOf = (serverId: string) =>
			Effect.gen(function* () {
				if (!serverCores.has(serverId)) yield* servers
				const coreId = serverCores.get(serverId)
				const core = (yield* known).find((candidate) => candidate.id === coreId)
				if (!core) return yield* ApiCallError.of(404, 'not_found', 'No listed Core has this server')
				return core
			})

		const revoke = (core: ListedCore) =>
			Effect.gen(function* () {
				yield* routesOf(core.id)
					.call(coreRoutes.Unpair)
					.pipe(
						Effect.catch((error) =>
							Effect.sync(() =>
								console.warn(
									`Core ${core.id} was not told it was removed; it learns from the backend`,
									error,
								),
							),
						),
					)
				yield* Effect.ignore(signOut(core.id))
				yield* backend.call(coreList.RemoveCore, { params: { id: core.id } }).pipe(
					// Already gone, which is what was asked for.
					Effect.catchIf(
						(error) => error.code === 'not_found',
						() => Effect.void,
					),
				)
				for (const [serverId, coreId] of serverCores) {
					if (coreId === core.id) serverCores.delete(serverId)
				}
				routes.delete(core.id)
				routing.delete(core.id)
				unreached.delete(core.id)
				checks.delete(core.id)
				listed = listed.filter((other) => other.id !== core.id)
				listing.delete('')
				sockets.get(core.id)?.close()
				sockets.delete(core.id)
			})

		const op = (coreId: string, startOp: (op: string) => Effect.Effect<unknown, ApiCallError>) =>
			Effect.scoped(
				Effect.gen(function* () {
					const id = crypto.randomUUID()
					const socket = socketOf(coreId)
					let started = false
					const ended = Deferred.makeUnsafe<void, ApiCallError>()
					const finish = (error: ApiCallError | null) =>
						Deferred.doneUnsafe(ended, error ? Effect.fail(error) : Effect.void)
					let down: ReturnType<typeof setTimeout> | undefined
					const stops = [
						socket.on('op_ended', (end) => {
							if (end.op !== id) return
							const { error } = end
							finish(error && ApiCallError.of(0, error.error, error.description))
						}),
						socket.on('resync', () => {
							if (!started) return
							Effect.runFork(
								Effect.option(routesOf(coreId).call(coreRoutes.ListOps)).pipe(
									Effect.tap((running) =>
										Effect.sync(() => {
											if (running._tag === 'Some' && !running.value.includes(id))
												finish(ApiCallError.of(0, 'unknown', 'Lost track of the operation'))
										}),
									),
								),
							)
						}),
						socket.onStatus((open) => {
							clearTimeout(down)
							if (open) return
							down = setTimeout(
								() => finish(ApiCallError.of(0, 'network_error', 'The Core went offline')),
								READY_MS,
							)
						}),
					]
					yield* Effect.addFinalizer(() =>
						Effect.sync(() => {
							clearTimeout(down)
							for (const stop of stops) stop()
						}),
					)
					// Open first, so the end cannot pass before anyone listens.
					yield* makeEvents(socket).ready()
					yield* startOp(id)
					started = true
					yield* Deferred.await(ended)
				}),
			)

		return Cores.of({
			list,
			routes: routesOf,
			events: (coreId) => makeEvents(socketOf(coreId)),
			find,
			coreOf,
			serverRoutes: (serverId) => Effect.map(coreOf(serverId), (core) => routesOf(core.id)),
			servers,
			url,
			reconnect,
			ticket,
			ensureSession,
			signIn,
			signOut,
			revoke,
			op,
			downloadUrl: (coreId, endpoint, location) =>
				Effect.gen(function* () {
					yield* routesOf(coreId).call(coreRoutes.ListOps)
					return trimBase(yield* url(coreId)) + target(endpoint, location as Input)
				}),
			joinNet: (server) => {
				const { net } = server
				const coreId = serverCores.get(server.server_id)
				const core = listed.find((candidate) => candidate.id === coreId)
				if (!core || routes.get(core.id)?.reached !== 'local') return net
				const ip = new URL(core.address).hostname.replace(/^\[|\]$/g, '')
				return { ...net, ip, port: net.game_port }
			},
		})
	})

const read = <A>(promise: () => Promise<A>) => Effect.promise(promise)
