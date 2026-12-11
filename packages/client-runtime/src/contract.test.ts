import { localAccounts } from '@amberite/contracts/app'
import { social } from '@amberite/contracts/backend'
import type { Endpoint } from '@amberite/contracts/protocol'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Exit, Fiber } from 'effect'
import { TestClock } from 'effect/testing'
import { describe, expect, it } from 'vite-plus/test'

import { makeBackend, sessionToken } from './backend.ts'
import { makeClient } from './contract.ts'
import { recorder } from './testing.ts'

const renameFile = {
	method: 'POST',
	path: '/v1/instances/{id}/files/{*path}',
	auth: 'session',
	dangerous: false,
	untimed: false,
	body: 'json',
	response: 'json',
} as Endpoint<{ id: string; path: string }, { force: boolean | null }, { name: string }, string[]>

const deleteCache = {
	method: 'DELETE',
	path: '/v1/cache',
	auth: 'session',
	dangerous: false,
	untimed: false,
	body: 'empty',
	response: 'empty',
} as Endpoint<null, null, void, void>

const writeFile = {
	method: 'PUT',
	path: '/v1/instances/{id}/file',
	auth: 'session',
	dangerous: false,
	untimed: false,
	body: 'raw',
	response: 'json',
} as Endpoint<{ id: string }, null, Blob, string[]>

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.exit(effect))

describe('a call', () => {
	const serve = (answer: () => Response, timeout?: number) => {
		const { sent, fetch } = recorder(answer)
		const client = makeClient({
			base: Effect.succeed('http://127.0.0.1:5000/secret/'),
			headers: () => Effect.succeed({ Authorization: 'Bearer session' }),
			fetch,
			...(timeout === undefined ? {} : { timeout: () => timeout }),
		})
		return { client, sent }
	}

	it('builds the URL, query and body from the endpoint', async () => {
		const { client, sent } = serve(() => Response.json(['done']))

		const answer = await Effect.runPromise(
			client.call(renameFile, {
				params: { id: 'a b/c', path: 'config/x y.json' },
				query: { force: true },
				body: { name: 'z' },
			}),
		)
		await Effect.runPromise(
			client.call(renameFile, {
				params: { id: 'a', path: 'b' },
				query: { force: null },
				body: { name: 'z' },
			}),
		)
		const file = new Blob(['file'])
		await Effect.runPromise(client.call(writeFile, { params: { id: 'a' }, body: file }))
		await Effect.runPromise(client.call(deleteCache))

		expect(answer).toEqual(['done'])
		expect(sent).toEqual([
			{
				url: 'http://127.0.0.1:5000/secret/v1/instances/a%20b%2Fc/files/config/x%20y.json?force=true',
				method: 'POST',
				headers: { Authorization: 'Bearer session', 'Content-Type': 'application/json' },
				body: { name: 'z' },
			},
			{
				url: 'http://127.0.0.1:5000/secret/v1/instances/a/files/b',
				method: 'POST',
				headers: { Authorization: 'Bearer session', 'Content-Type': 'application/json' },
				body: { name: 'z' },
			},
			{
				url: 'http://127.0.0.1:5000/secret/v1/instances/a/file',
				method: 'PUT',
				headers: { Authorization: 'Bearer session', 'Content-Type': 'application/octet-stream' },
				body: file,
			},
			{
				url: 'http://127.0.0.1:5000/secret/v1/cache',
				method: 'DELETE',
				headers: { Authorization: 'Bearer session' },
			},
		])
		expect(
			await Effect.runPromise(
				client.url(renameFile, { params: { id: 'i', path: 'p' }, query: { force: null } }),
			),
		).toBe('http://127.0.0.1:5000/secret/v1/instances/i/files/p')
	})

	it('dies on a param that would reach another route, and sends nothing', async () => {
		const { client, sent } = serve(() => Response.json([]))
		for (const params of [
			{ id: '..', path: 'x' },
			{ id: '', path: 'x' },
			{ id: 'a', path: 'config/../..' },
		]) {
			const exit = await run(
				client.call(renameFile, { params, query: { force: null }, body: { name: 'z' } }),
			)
			expect(Exit.hasDies(exit)).toBe(true)
		}
		expect(sent).toEqual([])
	})

	it('fails with the ApiError the route answered, or an unknown one', async () => {
		const refused = serve(() =>
			Response.json({ error: 'not_found', description: 'No such instance.' }, { status: 404 }),
		)
		expect(await run(refused.client.call(deleteCache))).toEqual(
			Exit.fail(ApiCallError.of(404, 'not_found', 'No such instance.')),
		)
		const gateway = serve(() => new Response('Bad Gateway', { status: 502 }))
		expect(await run(gateway.client.call(deleteCache))).toEqual(
			Exit.fail(ApiCallError.of(502, 'unknown', 'Bad Gateway')),
		)
		const offline = makeClient({
			base: Effect.succeed('http://127.0.0.1:5000'),
			headers: () => Effect.succeed({}),
			fetch: async () => {
				throw new TypeError('Failed to fetch')
			},
		})
		expect(await run(offline.call(deleteCache))).toEqual(
			Exit.fail(ApiCallError.of(0, 'network_error', 'Failed to fetch')),
		)
	})

	it('aborts its request when interrupted, and times out unless it sends a file', async () => {
		const signals: AbortSignal[] = []
		const client = makeClient({
			base: Effect.succeed('http://127.0.0.1:5000'),
			headers: () => Effect.succeed({}),
			timeout: () => 5000,
			fetch: (_url, { signal }) => {
				if (signal) signals.push(signal)
				return new Promise(() => {})
			},
		})
		const program = Effect.gen(function* () {
			const timed = yield* Effect.forkChild(client.call(deleteCache))
			const upload = yield* Effect.forkChild(
				client.call(writeFile, { params: { id: 'a' }, body: new Blob(['file']) }),
			)
			yield* TestClock.adjust('5 seconds')
			const timedOut = yield* Fiber.await(timed)
			const uploading = upload.pollUnsafe() === undefined
			yield* Fiber.interrupt(upload)
			return { timedOut, uploading }
		}).pipe(Effect.provide(TestClock.layer()))

		const { timedOut, uploading } = await Effect.runPromise(program)

		expect(timedOut).toEqual(
			Exit.fail(ApiCallError.of(0, 'network_error', 'No answer within 5 seconds')),
		)
		expect(uploading).toBe(true)
		expect(signals.map((signal) => signal.aborted)).toEqual([true, true])
	})
})

describe('the backend', () => {
	it('sends its User-Agent, and the session asked of the App only to routes that take one', async () => {
		const local = recorder(() => Response.json({ session: 'mra_session', user_id: 'u' }))
		const backend = recorder(() => new Response(null, { status: 204 }))
		const client = makeBackend({
			base: 'https://backend.example/',
			userAgent: 'amberite/1.2.3',
			session: sessionToken(
				makeClient({
					base: Effect.succeed('http://127.0.0.1:5000/secret'),
					headers: () => Effect.succeed({}),
					fetch: local.fetch,
				}),
			),
			fetch: backend.fetch,
		})

		await Effect.runPromise(client.call(social.RemoveFriend, { params: { id: 'friend' } }))
		await Effect.runPromise(
			client.call({ ...social.RemoveFriend, auth: 'none' }, { params: { id: 'friend' } }),
		)

		expect(local.sent.map((request) => request.url)).toEqual([
			`http://127.0.0.1:5000/secret${localAccounts.getActiveModrinthAccount.path}`,
		])
		expect(backend.sent).toEqual([
			{
				url: 'https://backend.example/friend/friend',
				method: 'DELETE',
				headers: { 'User-Agent': 'amberite/1.2.3', Authorization: 'Bearer mra_session' },
			},
			{
				url: 'https://backend.example/friend/friend',
				method: 'DELETE',
				headers: { 'User-Agent': 'amberite/1.2.3' },
			},
		])
	})
})
