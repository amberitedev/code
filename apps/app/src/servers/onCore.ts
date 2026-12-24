import type { Cores } from '@amberite/client-runtime/core'
import * as Effect from 'effect/Effect'

type CoreClient = Effect.Success<ReturnType<Cores['Service']['client']>>

/** Runs `call` on a Core, inside a scope for its client. */
export const onCore = <A, E, R>(
	cores: Cores['Service'],
	coreId: string,
	call: (core: CoreClient) => Effect.Effect<A, E, R>,
) => Effect.scoped(Effect.flatMap(cores.client(coreId), call))
