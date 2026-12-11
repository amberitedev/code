import type { GameInstance, SharedInstanceAttachment } from '@amberite/contracts/engine'
import { Effect, Exit, Fiber } from 'effect'
import { expect, it } from 'vite-plus/test'

import { fakeLocal } from '../testing/fake-local.ts'
import { publish_shared_instance } from './instance.ts'

const SHARE = { id: 'share', role: 'owner' } as SharedInstanceAttachment

/** A Local that starts a publish and has the instance with `SHARE`. `started` settles on the start. */
const setup = () => {
	const { promise: started, resolve } = Promise.withResolvers<string>()
	const local = fakeLocal((route, request) => {
		if (route === 'POST /app/ops/shared-instance-publish') {
			resolve((request.body as { op: string }).op)
			return undefined
		}
		if (route === 'GET /instances/a') return { id: 'a', shared_instance: SHARE } as GameInstance
		return route.startsWith('GET /app/') ? {} : undefined
	})
	const progress: Array<[number, number]> = []
	const publishing = Effect.gen(function* () {
		const fiber = yield* Effect.forkChild(
			publish_shared_instance('a', ['mods/a.jar'], [], null, (done, total) =>
				progress.push([done, total]),
			),
			{ startImmediately: true },
		)
		return { fiber, op: yield* Effect.promise(() => started) }
	})
	return { local, progress, publishing }
}

it('reports its op progress and succeeds with the share once the op ends', async () => {
	const { local, progress, publishing } = setup()
	const share = await Effect.runPromise(
		Effect.gen(function* () {
			const { fiber, op } = yield* publishing
			yield* local.send({
				type: 'progress',
				payload: { op: 'another', stage: null, done: 1, total: 1 },
			})
			yield* local.send({ type: 'progress', payload: { op, stage: null, done: 5, total: 10 } })
			yield* local.send({ type: 'progress', payload: { op, stage: null, done: 7, total: null } })
			yield* local.send({ type: 'op_ended', payload: { op, error: null, response: null } })
			return yield* Fiber.join(fiber)
		}).pipe(Effect.provide(local.layer)),
	)
	expect(share).toEqual(SHARE)
	expect(progress).toEqual([
		[5, 10],
		[7, 7],
	])
})

it("fails with the op's error", async () => {
	const { local, publishing } = setup()
	const exit = await Effect.runPromise(
		Effect.gen(function* () {
			const { fiber, op } = yield* publishing
			yield* local.send({
				type: 'op_ended',
				payload: {
					op,
					error: { error: 'shared_instance_limit_reached', description: 'Too many' },
					response: null,
				},
			})
			return yield* Fiber.await(fiber)
		}).pipe(Effect.provide(local.layer)),
	)
	expect(Exit.isFailure(exit) && Exit.findErrorOption(exit)).toMatchObject({
		value: { code: 'shared_instance_limit_reached', description: 'Too many' },
	})
	expect(local.sent()).toEqual(['POST /app/ops/shared-instance-publish'])
})
