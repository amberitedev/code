import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as PubSub from 'effect/PubSub'
import * as Stream from 'effect/Stream'

/** Closes every open floating menu at once, as opening a modal does. The App provides one. */
export class FloatingMenus extends Context.Service<
	FloatingMenus,
	{
		/** Each time `dismiss` runs, for an open menu to close on. */
		readonly dismissals: Stream.Stream<void>
		readonly dismiss: Effect.Effect<void>
	}
>()('@amberite/effect-ui/providers/floating-menu/FloatingMenus') {
	static readonly layer = Layer.effect(
		FloatingMenus,
		Effect.map(PubSub.unbounded<void>(), (pubsub) =>
			FloatingMenus.of({
				dismissals: Stream.fromPubSub(pubsub),
				dismiss: Effect.asVoid(PubSub.publish(pubsub, undefined)),
			}),
		),
	)
}
