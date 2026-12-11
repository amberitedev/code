import { Cores } from '@amberite/client-runtime/cores'
import { wire } from '@amberite/client-runtime/wire'
import type { ListedCore } from '@amberite/contracts/backend'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { Effect, Schema, Stream } from 'effect'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const Core = wire<ListedCore>()

const Message = UiSchema.TaggedEnum({
	Loaded: { cores: Schema.Array(Core) },
	FailedToLoad: {},
	ClickedCore: { core: Core },
	HidModal: {},
})

export const ChooseCoreEvents = UiSchema.TaggedEnum({
	/** The Core a new server goes on, or null when the user backed out or the list failed. */
	Picked: { core: Schema.NullOr(Core) },
})

// `ensureCore`, then the list the user picks from.
const loadCores = Effect.gen(function* () {
	const cores = yield* Cores
	// PORT: features/cores/use-cores.ts `openAddCore`, which `ensureCore` opened with no Core.
	if ((yield* cores.list).length === 0) return Message.Loaded({ cores: [] })
	return Message.Loaded({ cores: yield* cores.list })
}).pipe(
	Effect.catch((cause) =>
		Effect.sync(() => {
			console.error('Failed to load Cores', cause)
			// PORT: addNotification({ type: 'error', title: 'Could not load your Cores',
			// text: 'Check your connection, then try again.' }), from the notification manager.
			return Message.FailedToLoad()
		}),
	),
)

/**
 * Decides which Core a new server goes on. While `picking` is true it loads the account's Cores,
 * asks only when there are several, and emits `Picked` once: the parent then sets `picking` false.
 */
export const ChooseCoreModal = Html.component({
	name: 'ChooseCoreModal',
	props: Schema.Struct({ picking: Schema.Boolean }),
	model: Schema.Struct({ cores: Schema.Array(Core), open: Schema.Boolean }),
	message: Message,
	events: ChooseCoreEvents,
}).make({
	init: () => ({ cores: [], open: false }),
	update: {
		Loaded: ($, { cores }) =>
			!$.props.picking
				? $.model
				: cores.length <= 1
					? $.evolve({ cores }).emit(ChooseCoreEvents.Picked({ core: cores[0] ?? null }))
					: $.evolve({ cores, open: true }),
		FailedToLoad: ($) => $.emit(ChooseCoreEvents.Picked({ core: null })),
		ClickedCore: ($, { core }) => $.evolve({ open: false }).emit(ChooseCoreEvents.Picked({ core })),
		// Closed without a pick. A pick closes it too, and has already answered.
		HidModal: ($) =>
			$.model.open
				? $.evolve({ open: false }).emit(ChooseCoreEvents.Picked({ core: null }))
				: $.model,
	},
	subscriptions: ({ props }) => [
		props.picking && Subscription.make('pick', Stream.fromEffect(loadCores)),
	],
	view: (h, model) =>
		NewModal(h, {
			props: { open: model.open, header: 'Choose a Core', maxWidth: '460px', width: '100%' },
			onEmit: (event) => (event._tag === 'Hide' ? Message.HidModal() : undefined),
			slots: {
				body: h.div.class('flex flex-col gap-2').children(
					model.cores.map((core) =>
						Button(h)
							.key(core.id)
							.class('w-full')
							.on('click', Message.ClickedCore({ core }))
							.children(
								h.span
									.class('flex min-w-0 flex-col')
									.children(
										h.span.class('truncate').children(core.name),
										h.span
											.class('truncate text-sm font-normal text-secondary')
											.children(core.address),
									),
							),
					),
				),
			},
		}),
})
