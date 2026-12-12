import { Effect, Schedule } from 'effect'

/** Runs `run` once after `ms`. The returned function cancels it, and is safe to call after it ran. */
export function after(ms: number, run: () => void): () => void {
	const fiber = Effect.runFork(Effect.sleep(ms).pipe(Effect.andThen(Effect.sync(run))))
	return () => fiber.interruptUnsafe()
}

/** Runs `run` every `ms`, up to `times` times. The returned function stops it. */
export function every(ms: number, times: number, run: () => void): () => void {
	const fiber = Effect.runFork(
		Effect.sync(run).pipe(Effect.repeat({ times: times - 1, schedule: Schedule.spaced(ms) })),
	)
	return () => fiber.interruptUnsafe()
}
