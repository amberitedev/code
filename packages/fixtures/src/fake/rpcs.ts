import * as Effect from 'effect/Effect'
import type * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import { type Rpc, type RpcGroup, RpcSchema } from 'effect/rpc'

// Each call the fixture lacks is warned about once; the harness reads the warnings.
const missing = new Set<string>()

/**
 * `answers` for `group`. Every other call waits forever, which shows as a page still loading,
 * and logs `[fixture] no answer for <group>.<call>`.
 */
export const fakeGroup = <R extends Rpc.Any>(
	name: string,
	group: RpcGroup.RpcGroup<R>,
	answers: Partial<RpcGroup.HandlersFrom<R>>,
): Layer.Layer<Rpc.ToHandler<R>> => {
	const unanswered = Object.fromEntries(
		// Every group's members carry their schemas; `Rpc.Any` only leaves them out of the type.
		Array.from(group.requests.values() as Iterable<Rpc.AnyWithProps>, (rpc) => {
			const note = () => {
				const call = `${name}.${rpc._tag}`
				if (!missing.has(call)) console.warn(`[fixture] no answer for ${call}`)
				missing.add(call)
			}
			return [
				rpc._tag,
				RpcSchema.isStreamSchema(rpc.successSchema)
					? () => Stream.unwrap(Effect.sync(() => (note(), Stream.never)))
					: () => Effect.flatMap(Effect.sync(note), () => Effect.never),
			]
		}),
	)
	// Built from the group's own list, so it has every tag; TypeScript cannot follow the map.
	const handlers = { ...unanswered, ...answers } as unknown as RpcGroup.HandlersFrom<R>
	// @effect-diagnostics-next-line unsafeEffectTypeAssertion:off -- these handlers need no services; the generic group hides that
	return group.toLayer(handlers) as Layer.Layer<Rpc.ToHandler<R>>
}
