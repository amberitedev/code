import { Clock, Effect } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

const RATE_WINDOW_MS = 5000

export interface SharedInstancePublishTask {
	readonly id: string
	readonly instanceId: string
	readonly instanceName: string
	readonly iconPath: string | null
	readonly status: 'running' | 'succeeded' | 'failed'
	readonly uploadedBytes: number
	readonly totalBytes: number
	readonly rate: number
	readonly createdAt: string
	readonly finishedAt?: string
	readonly error?: string
	readonly details?: string
}

export type SharedInstancePublishes = ReadonlyMap<string, SharedInstancePublishTask>

/** The publishes this App ran, by task id in start order, for the download manager. */
export const sharedInstancePublishesAtom = Atom.make<SharedInstancePublishes>(new Map()).pipe(
	Atom.keepAlive,
)

/** The publishes as a shared key: `reads: { publishes: SharedInstancePublishesKey }`. */
export const SharedInstancePublishesKey = UiAtom.share(sharedInstancePublishesAtom, {
	name: 'SharedInstancePublishes',
})

export function findRunningSharedInstancePublish(
	publishes: SharedInstancePublishes,
	instanceId: string,
) {
	for (const task of publishes.values()) {
		if (task.instanceId === instanceId && task.status === 'running') return task
	}
	return null
}

export function getSharedInstancePublishRate(task: SharedInstancePublishTask) {
	return task.status === 'running' ? task.rate : 0
}

/**
 * Shows a publish in the download manager and returns how to report on it. For the publishing
 * Command's body, whose layer has the window's `AtomRegistry`.
 */
export const trackSharedInstancePublish = (instance: {
	readonly id: string
	readonly name: string
	readonly icon_path?: string | null
}) =>
	Effect.gen(function* () {
		const registry = yield* AtomRegistry.AtomRegistry
		const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
		const id = `shared-instance-publish-${crypto.randomUUID()}`
		const change = (
			f: (task: SharedInstancePublishTask) => SharedInstancePublishTask | undefined,
		) =>
			Effect.sync(() => {
				const tasks = registry.get(sharedInstancePublishesAtom)
				const task = tasks.get(id)
				const next = task && f(task)
				if (next) registry.set(sharedInstancePublishesAtom, new Map(tasks).set(id, next))
			})
		const finish = (status: SharedInstancePublishTask['status'], error?: string) =>
			Effect.flatMap(Clock.currentTimeMillis, (now) =>
				change((task) => ({
					...task,
					status,
					finishedAt: new Date(now).toISOString(),
					rate: 0,
					...(error === undefined ? {} : { error }),
				})),
			)

		registry.set(
			sharedInstancePublishesAtom,
			new Map(registry.get(sharedInstancePublishesAtom)).set(id, {
				id,
				instanceId: instance.id,
				instanceName: instance.name,
				iconPath: instance.icon_path ?? null,
				status: 'running',
				uploadedBytes: 0,
				totalBytes: 0,
				rate: 0,
				createdAt,
			}),
		)
		const samples: Array<{ readonly time: number; readonly bytes: number }> = []

		return {
			update: (uploadedBytes: number, totalBytes: number) =>
				Effect.flatMap(Clock.currentTimeMillis, (now) =>
					change((task) => {
						if (task.status !== 'running') return undefined
						samples.push({ time: now, bytes: uploadedBytes })
						while (samples.length > 2 && now - (samples[1]?.time ?? now) >= RATE_WINDOW_MS)
							samples.shift()
						const oldest = samples[0] ?? { time: now, bytes: uploadedBytes }
						const elapsed = now - oldest.time
						const rate = elapsed >= 1000 ? ((uploadedBytes - oldest.bytes) * 1000) / elapsed : 0
						return { ...task, rate, uploadedBytes, totalBytes }
					}),
				),
			succeed: finish('succeeded'),
			fail: (error: string) => finish('failed', error),
			setDetails: (details: string) => change((task) => ({ ...task, details })),
		}
	})
