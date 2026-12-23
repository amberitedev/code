import './ReadyTransition.css'

import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

/** How long the blank fades out, then the content fades in: the old `ready-fade`. */
const FADE_MS = 200

const Phase = Schema.Literals(['idle', 'pending', 'leaving', 'shown'])

const Message = UiSchema.TaggedEnum({ Pending: { pending: Schema.Boolean }, Left: {} })

/**
 * Where the content is in the old App's out-in fade. Content ready on its first frame never
 * fades (`idle`); content that waited at all, however briefly, lets its blank fade out
 * (`leaving`), then fades in (`shown`).
 */
const ReadyFade = Html.component({
	name: 'ReadyFade',
	props: Schema.Struct({ pending: Schema.Boolean }),
	model: Phase,
	message: Message,
}).make({
	init: ({ props }) => (props.pending ? 'pending' : 'idle'),
	update: {
		Pending: ($, { pending }) =>
			pending ? 'pending' : $.model === 'pending' ? 'leaving' : $.model,
		Left: ($) => ($.model === 'leaving' ? 'shown' : $.model),
	},
	subscriptions: ({ props, model }) => [
		Subscription.make('pending', props.pending, (pending) =>
			Stream.make(Message.Pending({ pending })),
		),
		...(model === 'leaving'
			? [
					Subscription.make(
						'leave',
						Stream.fromEffect(Effect.as(Effect.sleep(FADE_MS), Message.Left())),
					),
				]
			: []),
	],
	parts: (_, phase) => ({ phase }),
})

/**
 * Content that loads before it shows, as the old App's `ReadyTransition`. While `pending` it stays
 * blank and marks itself `data-loading`, which runs the page loading bar. Content ready on its
 * first frame shows at once; after any wait, such as a new folder's, the blank fades out, then the content fades in.
 */
export const ReadyTransition = <M, R>(
	h: Html.H<M>,
	{
		key,
		pending,
		content,
	}: { readonly key: string; readonly pending: boolean; readonly content: View.Content<M, R> },
) =>
	ReadyFade(h, {
		key,
		props: { pending },
		view: ({ phase }) =>
			phase === 'pending' || pending
				? h.div
						.class('ready-transition-pending')
						.attrs({ 'data-loading': '', 'aria-hidden': 'true' })
				: phase === 'leaving'
					? h.div
							.class('ready-transition-pending ready-transition-leave')
							.attr('aria-hidden', 'true')
					: h.div.class(phase === 'shown' ? 'ready-transition-fade' : 'contents').children(content),
	})
