import type { InstallJobSnapshot } from '@amberite/contracts/engine'
import { Effect, Exit, Fiber } from 'effect'
import { expect, it } from 'vite-plus/test'

import { fakeLocal } from '../testing/fake-local.ts'
import { InstallJobFailed, wait_for_install_job } from './install.ts'

const job = (status: InstallJobSnapshot['status'], id = 'job'): InstallJobSnapshot =>
	({ job_id: id, status, error: null }) as InstallJobSnapshot

/** A Local whose `GET /install-jobs/job` answers `server.job`. `read` settles on the first read. */
const setup = (status: InstallJobSnapshot['status']) => {
	const server = { job: job(status) }
	const { promise: read, resolve } = Promise.withResolvers<void>()
	const local = fakeLocal((route) => {
		if (route !== 'GET /install-jobs/job') return undefined
		resolve()
		return server.job
	})
	/** Waits on the job from a fiber, once it has read the job and listens. */
	const waiting = Effect.gen(function* () {
		const fiber = yield* Effect.forkChild(wait_for_install_job('job'), { startImmediately: true })
		yield* Effect.promise(() => read)
		return fiber
	})
	return { server, local, waiting }
}

it('settles a job that already finished with one read', async () => {
	const { local } = setup('succeeded')
	const done = await Effect.runPromise(
		wait_for_install_job('job').pipe(Effect.provide(local.layer)),
	)
	expect(done.status).toBe('succeeded')
	expect(local.sent()).toEqual(['GET /install-jobs/job'])
})

it('waits for the job to finish, skipping other jobs and its unfinished updates', async () => {
	const { local, waiting } = setup('running')
	const done = await Effect.runPromise(
		Effect.gen(function* () {
			const fiber = yield* waiting
			yield* local.send({ type: 'install_job', payload: job('succeeded', 'other') })
			yield* local.send({ type: 'install_job', payload: job('running') })
			yield* local.send({ type: 'install_job', payload: job('succeeded') })
			return yield* Fiber.join(fiber)
		}).pipe(Effect.provide(local.layer)),
	)
	expect(done.job_id).toBe('job')
	expect(local.sent()).toEqual(['GET /install-jobs/job'])
})

it('reads the job again on a resync, and fails with its error when it failed', async () => {
	const { server, local, waiting } = setup('running')
	const exit = await Effect.runPromise(
		Effect.gen(function* () {
			const fiber = yield* waiting
			server.job = {
				...job('failed'),
				error: { code: 'shared_instance_deleted', message: 'Gone' },
			}
			yield* local.send({ type: 'resync' })
			return yield* Fiber.await(fiber)
		}).pipe(Effect.provide(local.layer)),
	)
	expect(local.sent()).toEqual(['GET /install-jobs/job', 'GET /install-jobs/job'])
	expect(exit).toEqual(
		Exit.fail(
			new InstallJobFailed({
				job: server.job,
				code: 'shared_instance_deleted',
				message: 'Gone',
				error: server.job.error,
			}),
		),
	)
})
