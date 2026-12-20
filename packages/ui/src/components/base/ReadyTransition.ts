import './ReadyTransition.css'

import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

/** How long a load runs before it is a real wait: the page loading bar's own delay. */
const READY_WAIT = 300

const Message = UiSchema.TaggedEnum({ Waited: {} })

/** Whether the content has waited longer than `READY_WAIT`, from when it last began to wait. */
const ReadyWait = Html.component({
	name: 'ReadyWait',
	props: Schema.Struct({ pending: Schema.Boolean }),
	model: Schema.Boolean,
	message: Message,
}).make({
	init: () => false,
	update: () => true,
	subscriptions: ({ props }) =>
		props.pending
			? [
					Subscription.make(
						'wait',
						Stream.fromEffect(Effect.as(Effect.sleep(READY_WAIT), Message.Waited())),
					),
				]
			: [],
	parts: (_, waited) => ({ waited }),
})

/**
 * Content that loads before it shows, as the old App's `ReadyTransition`. While `pending` it stays
 * blank and marks itself `data-loading`, which runs the page loading bar. Content ready within the
 * bar's delay shows at once; after a real wait, such as a remote Core's, it fades in.
 */
export const ReadyTransition = <M, R>(
	h: Html.H<M>,
	{
		key,
		pending,
		content,
	}: { readonly key: string; readonly pending: boolean; readonly content: View.Content<M, R> },
) =>
	ReadyWait(h, {
		key,
		props: { pending },
		view: ({ waited }) =>
			pending
				? h.div
						.class('ready-transition-pending')
						.attrs({ 'data-loading': '', 'aria-hidden': 'true' })
				: h.div.class(waited ? 'ready-transition-fade' : 'contents').children(content),
	})
