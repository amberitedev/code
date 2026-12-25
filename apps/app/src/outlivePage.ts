import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'

/** Finishes a change whose page or popup closes meanwhile, which would leave it half made. */
export const outlivePage = <A, E, R>(change: Effect.Effect<A, E, R>) =>
	change.pipe(Effect.forkDetach, Effect.flatMap(Fiber.join))
