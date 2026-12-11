import type { LocalEvent } from '@amberite/contracts/app'
import { makeClient } from '@amberite/client-runtime/contract'
import { EventSocket, makeEvents } from '@amberite/client-runtime/events'
import { Local } from '@amberite/client-runtime/local'
import { recorder } from '@amberite/client-runtime/testing'
import { Effect, Fiber } from 'effect'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'

import { type ExternalFileProgress, saveExternal } from './ops.ts'

const LOCAL = 'http://127.0.0.1:5000/secret'
const OP = 'op-1'

class FakeSocket {
	static OPEN = 1
	static opened: FakeSocket[] = []
	readyState = 0
	onopen = () => {}
	onmessage: (message: { data: string }) => void = () => {}
	onclose = () => {}

	constructor() {
		FakeSocket.opened.push(this)
	}

	send() {}

	close() {}

	open() {
		this.readyState = FakeSocket.OPEN
		this.onopen()
	}

	receive(event: LocalEvent) {
		this.onmessage({ data: JSON.stringify(event) })
	}
}

beforeEach(() => {
	FakeSocket.opened = []
	vi.stubGlobal('WebSocket', FakeSocket)
})
afterEach(() => {
	vi.unstubAllGlobals()
})

/** The App, which runs the ops it is asked to and lists `running` as its ops. */
function app(running: string[]) {
	const api = recorder((request) =>
		request.url === `${LOCAL}/app/ops`
			? Response.json(running)
			: new Response(null, { status: 204 }),
	)
	const socket = new EventSocket<LocalEvent>({ url: Effect.succeed('ws://127.0.0.1:5000/events') })
	const local = Local.of({
		...makeClient({
			base: Effect.succeed(LOCAL),
			headers: () => Effect.succeed({}),
			fetch: api.fetch,
		}),
		base: LOCAL,
		events: makeEvents(socket),
		fileUrl: (path) => path,
		thumbnailUrl: (path) => path,
	})
	const started = async () => {
		await vi.waitFor(() => expect(FakeSocket.opened).toHaveLength(1))
		const opened = FakeSocket.opened[0]!
		opened.open()
		await vi.waitFor(() =>
			expect(api.sent.map(({ method, url }) => `${method} ${url}`)).toContain(
				`POST ${LOCAL}/app/ops/external-save`,
			),
		)
		return opened
	}
	const listed = () =>
		api.sent.some(({ method, url }) => method === 'GET' && url === `${LOCAL}/app/ops`)
	return { local, started, listed }
}

const save = { op: OP, path: 'C:/file.zip', url: 'https://core/file', headers: {} }

it('reports its own op until it ends, and nothing of another op', async () => {
	const { local, started } = app([OP])
	const progress: ExternalFileProgress[] = []
	const ended = await Effect.runPromise(
		Effect.gen(function* () {
			const running = yield* Effect.forkChild(
				saveExternal(save, (step) => progress.push(step)).pipe(Effect.provideService(Local, local)),
			)
			const socket = yield* Effect.promise(started)
			socket.receive({
				type: 'progress',
				payload: { op: 'other', stage: 'downloading', done: 9, total: 9 },
			})
			socket.receive({
				type: 'progress',
				payload: { op: OP, stage: 'downloading', done: 1, total: 4 },
			})
			socket.receive({ type: 'progress', payload: { op: OP, stage: null, done: 4, total: null } })
			socket.receive({ type: 'op_ended', payload: { op: OP, error: null, response: null } })
			return yield* Fiber.join(running)
		}),
	)
	expect(ended).toEqual({ op: OP, error: null, response: null })
	expect(progress).toEqual([
		{ stage: 'downloading', downloadedBytes: 1, totalBytes: 4 },
		{ stage: 'waiting', downloadedBytes: 4, totalBytes: null },
	])
})

it('ends as lost when a resync finds the App no longer runs it', async () => {
	const { local, started, listed } = app([])
	const ended = await Effect.runPromise(
		Effect.gen(function* () {
			const running = yield* Effect.forkChild(
				saveExternal(save, () => {}).pipe(Effect.provideService(Local, local)),
			)
			const socket = yield* Effect.promise(started)
			// A resync before the start is answered is not one the op can be lost in.
			yield* Effect.promise(() =>
				vi.waitFor(() => {
					socket.receive({ type: 'resync' })
					expect(listed()).toBe(true)
				}),
			)
			return yield* Fiber.join(running)
		}),
	)
	expect(ended).toEqual({
		op: OP,
		error: { error: 'unknown', description: 'Lost track of the operation' },
		response: null,
	})
})
