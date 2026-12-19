import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { type EngineClient, engineAt, type Where } from '@amberite/client-runtime/instances'
import * as Effect from 'effect/Effect'

/**
 * Runs `call` on the engine that holds the instances at `where`, inside a scope for a Core's
 * client. A Command's layer captures what it needs with `engines`.
 */
export const onEngine = <A, E, R>(
	where: Where,
	call: (engine: EngineClient) => Effect.Effect<A, E, R>,
) => Effect.scoped(Effect.flatMap(engineAt(where), call))

/** The services `onEngine` needs, for a Command's layer to capture once. */
export const engines = Effect.context<Engine | Cores>()
