import type { ListedCore } from '@amberite/contracts/backend'
import { core } from '@amberite/contracts/core'
import { type ErrorCode, PROTOCOL_VERSION } from '@amberite/contracts/protocol'
import { Effect, Exit, Fiber, Stream } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { makeClient } from './contract.ts'
import { type CoresShape, makeCores, ProtocolMismatch } from './cores.ts'
import { makeLocal } from './local.ts'
import { recorder, type Sent } from './testing.ts'

const ACCOUNTS = 'https://accounts.example'
const LOCAL = 'http://127.0.0.1:5000/secret'
/** The local proxy `connectCore` opens for the Core, with its capability path. */
const PROXY = 'http://127.0.0.1:5000/c0ffee'
const SERVER = '00000000-0000-4000-8000-000000000001'
const CORE: ListedCore = {
	id: 'core',
	name: 'Core',
	version: null,
	address: 'https://192.168.1.2:16662',
	public_address: null,
	cert_fingerprint: 'ab'.repeat(32),
	created: '',
	last_seen: '',
}

const error = (code: ErrorCode, status = 401) =>
	Response.json({ error: code, description: '' }, { status })

/**
 * The App, the backend and a Core, logging every request in one list. The backend lists `CORE`
 * and numbers its tickets; the Core answers its health with `protocol`, and any other request
 * with the next of `answers`, or `[]`.
 */
function world() {
	const state = {
		protocol: PROTOCOL_VERSION,
		connected: true,
		hasSession: false,
		signIns: [] as unknown[],
		answers: [] as Response[],
		tickets: 0,
	}
	const log: Sent[] = []
	const local = recorder((request) => {
		log.push(request)
		const path = `${request.method} ${request.url.slice(LOCAL.length).split('?')[0]}`
		switch (path) {
			case 'GET /app/accounts/modrinth/active':
				return Response.json({ session: 'mra_account', user_id: 'user' })
			case 'POST /app/cores/connect': {
				const { introduced } = request.body as { introduced: string[] | null }
				state.connected ||= introduced !== null
				return Response.json({
					base: PROXY,
					reached: state.connected ? 'internet' : null,
					dialer: state.connected ? null : { id: 'cd'.repeat(32), candidates: [] },
				})
			}
			case 'POST /app/cores/sessions':
				state.signIns.push(request.body)
				state.hasSession = true
				return Response.json({})
			case 'GET /app/cores/sessions':
				return Response.json(state.hasSession)
		}
		return new Response(null, { status: 204 })
	})
	const remote = recorder((request) => {
		log.push(request)
		const { url } = request
		if (url === `${ACCOUNTS}/cores`) return Response.json([CORE])
		if (url.endsWith('/ticket')) return Response.json({ ticket: `ticket-${++state.tickets}` })
		if (url.endsWith('/introduce')) return Response.json({ candidates: ['203.0.113.5:16662'] })
		if (url === `${PROXY}/health`)
			return Response.json({ protocol: state.protocol, version: '0.0.0', core_id: CORE.id })
		if (url.startsWith(PROXY)) return state.answers.shift() ?? Response.json([])
		return new Response(null, { status: 204 })
	})
	const client = (base: string, fetch: typeof local.fetch, headers: Record<string, string> = {}) =>
		makeClient({ base: Effect.succeed(base), headers: () => Effect.succeed(headers), fetch })
	const run = <A, E>(use: (cores: CoresShape) => Effect.Effect<A, E>) =>
		Effect.runPromise(
			Effect.scoped(
				Effect.flatMap(
					makeCores({
						backend: client(ACCOUNTS, remote.fetch, { Authorization: 'Bearer mra_account' }),
						local: client(LOCAL, local.fetch),
						fetch: remote.fetch,
					}),
					use,
				),
			),
		)
	const lines = () => log.map(({ method, url }) => `${method} ${url}`)
	return { state, log, lines, run }
}

describe('a Core call', () => {
	it('lists the Cores, connects, and checks the protocol before its first call', async () => {
		const api = world()
		await api.run((cores) => cores.routes(CORE.id).call(core.ListSessions))
		expect(api.lines()).toEqual([
			`GET ${ACCOUNTS}/cores`,
			`GET ${LOCAL}/app/accounts/modrinth/active`,
			`POST ${LOCAL}/app/cores/connect`,
			`GET ${PROXY}/health`,
			`GET ${PROXY}/sessions`,
		])
		expect(api.log[2]?.body).toEqual({
			core_id: CORE.id,
			account: 'user',
			address: CORE.address,
			fingerprint: CORE.cert_fingerprint,
			introduced: null,
		})
	})

	it('sends every dangerous action with a ticket of its own, and never the account token', async () => {
		const api = world()
		await api.run((cores) =>
			Effect.gen(function* () {
				yield* cores.routes(CORE.id).call(core.DeleteServer, { params: { id: SERVER } })
				yield* cores.routes(CORE.id).call(core.RevokeSession, { params: { id: 'other' } })
				yield* cores.routes(CORE.id).call(core.ListSessions)
			}),
		)
		const toCore = api.log.filter(({ url }) => url.startsWith(PROXY) && !url.endsWith('/health'))
		expect(toCore.map(({ url, headers }) => [url, headers])).toEqual([
			[`${PROXY}/servers/${SERVER}`, { 'x-amberite-ticket': 'ticket-1' }],
			[`${PROXY}/sessions/other`, { 'x-amberite-ticket': 'ticket-2' }],
			[`${PROXY}/sessions`, {}],
		])
	})

	it('signs in once and sends again a call its session no longer works for', async () => {
		const api = world()
		api.state.answers = [error('invalid_credentials'), Response.json([])]
		const exit = await api.run((cores) =>
			Effect.exit(cores.routes(CORE.id).call(core.ListSessions)),
		)
		expect(exit).toEqual(Exit.succeed([]))
		expect(api.state.signIns).toEqual([
			{ core_id: CORE.id, account: 'user', fingerprint: CORE.cert_fingerprint, ticket: 'ticket-1' },
		])
		expect(api.lines().filter((line) => line.includes(PROXY))).toEqual([
			`GET ${PROXY}/health`,
			`GET ${PROXY}/sessions`,
			`GET ${PROXY}/sessions`,
		])

		api.state.answers = [error('invalid_credentials'), error('invalid_credentials')]
		const refused = await api.run((cores) =>
			Effect.exit(cores.routes(CORE.id).call(core.ListSessions)),
		)
		expect(refused).toMatchObject({ _tag: 'Failure' })
		expect(api.state.signIns).toHaveLength(2)
	})

	it('connects again through the backend and sends again a call that found the Core offline', async () => {
		const api = world()
		await api.run((cores) =>
			Effect.gen(function* () {
				yield* cores.list
				api.state.connected = false
				api.state.answers = [error('core_offline', 503), Response.json([])]
				return yield* cores.routes(CORE.id).call(core.ListSessions)
			}),
		)
		expect(api.lines().filter((line) => line.endsWith('/introduce'))).toHaveLength(1)
		expect(api.lines().filter((line) => line === `GET ${PROXY}/sessions`)).toHaveLength(2)
	})

	it('refuses every call but updating a Core on another protocol, and checks again after', async () => {
		const api = world()
		api.state.protocol = 0
		await api.run((cores) =>
			Effect.gen(function* () {
				const routes = cores.routes(CORE.id)
				const refused = yield* Effect.flip(routes.call(core.GetStorage))
				expect(refused).toBeInstanceOf(ProtocolMismatch)
				expect(refused).toMatchObject({ side: 'core', code: 'unsupported' })
				yield* routes.call(core.InstallUpdate, { body: {} })

				api.state.protocol = PROTOCOL_VERSION
				yield* Effect.all([routes.call(core.GetStorage), routes.call(core.GetStorage)], {
					concurrency: 'unbounded',
				})
				yield* routes.call(core.GetStorage)
			}),
		)
		expect(api.lines().filter((line) => line.endsWith('/health'))).toHaveLength(2)
		expect(api.lines().filter((line) => line.endsWith('/storage'))).toHaveLength(3)
	})
})

class FakeSocket {
	static OPEN = 1
	static opened: FakeSocket[] = []
	readyState = 0
	sent: unknown[] = []
	closed = false
	onopen = () => {}
	onmessage: (message: { data: string }) => void = () => {}
	onclose = () => {}
	readonly url: string

	constructor(url: string) {
		this.url = url
		FakeSocket.opened.push(this)
	}

	send(text: string) {
		this.sent.push(JSON.parse(text))
	}

	close() {
		this.closed = true
	}

	open() {
		this.readyState = FakeSocket.OPEN
		this.onopen()
	}

	receive(event: unknown) {
		this.onmessage({ data: JSON.stringify(event) })
	}
}

describe('event sockets', () => {
	beforeEach(() => {
		FakeSocket.opened = []
		vi.stubGlobal('WebSocket', FakeSocket)
	})
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	const opened = async () => {
		await vi.waitFor(() => expect(FakeSocket.opened).toHaveLength(1))
		const socket = FakeSocket.opened[0]!
		socket.open()
		return socket
	}

	it("opens a Core's socket at its route, holding each topic for its scope", async () => {
		const api = world()
		const topic = { type: 'server', id: SERVER } as const
		await api.run((cores) =>
			Effect.gen(function* () {
				const events = cores.events(CORE.id)
				const power = yield* Effect.forkChild(
					Stream.runCollect(Stream.take(events.on('power_state'), 1)),
				)
				const held = yield* Effect.forkChild(
					Effect.scoped(Effect.andThen(events.subscribe(topic), Effect.never)),
				)
				const socket = yield* Effect.promise(opened)
				socket.receive({ type: 'power_state', payload: { server: SERVER, state: 'running' } })
				expect(yield* Fiber.join(power)).toEqual([{ server: SERVER, state: 'running' }])
				yield* Fiber.interrupt(held)

				expect(socket.url).toBe('ws://127.0.0.1:5000/c0ffee/events')
				expect(socket.sent).toEqual([
					{ type: 'subscribe', topic },
					{ type: 'unsubscribe', topic },
				])
				expect(socket.closed).toBe(true)
			}),
		)
	})

	it("opens the App's socket beside its routes", async () => {
		const exit = await Effect.runPromise(
			Effect.scoped(
				Effect.exit(
					Effect.gen(function* () {
						const local = yield* makeLocal(`${LOCAL}/`)
						const status = yield* Effect.forkChild(
							Stream.runCollect(Stream.take(local.events.status, 2)),
						)
						yield* Effect.promise(opened)
						return yield* Fiber.join(status)
					}),
				),
			),
		)
		expect(exit).toEqual(Exit.succeed([false, true]))
		expect(FakeSocket.opened[0]?.url).toBe('ws://127.0.0.1:5000/secret/events')
	})
})
