import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import type * as Scope from 'effect/Scope'

import { coreKeys, Cores } from './core.ts'
import { Engine } from './engine.ts'

/** Where an instance lives: this machine, or one of the account's Cores. */
export const Where = Schema.TaggedUnion({
	Local: {},
	Core: { coreId: Schema.String, name: Schema.String },
})
export type Where = typeof Where.Type

/** The Reactivity keys of a live feed at `where`: a Core's, and none for this machine's engine. */
export const feedKeys = (where: Where) => (where._tag === 'Core' ? coreKeys(where.coreId) : [])

/** An engine's RPC client: this machine's, or a Core's, which answers the same calls. */
export type EngineClient = Engine['Service']

/** The engine that holds the instances at `where`. A Core's client lives while the scope does. */
export const engineAt = Effect.fn('engineAt')(function* (
	where: Where,
): Effect.fn.Return<EngineClient, never, Engine | Cores | Scope.Scope> {
	if (where._tag === 'Local') return yield* Engine
	return yield* Effect.flatMap(Cores, (cores) => cores.client(where.coreId))
})

/** A Core whose watch failed or ended. */
export class CoreOffline extends Schema.TaggedError<CoreOffline>()('CoreOffline', {
	coreId: Schema.String,
}) {}
