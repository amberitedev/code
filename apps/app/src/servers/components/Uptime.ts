import { formatServerUptime } from '@amberite/ui/components/servers/labels/ServerUptimeLabel'
import * as Clock from 'effect/Clock'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const Message = UiSchema.TaggedEnum({ Ticked: { now: Schema.Number } })

/** How long ago `since` was, counting up each second. */
export const Uptime = Html.component({
	name: 'Uptime',
	props: Schema.Struct({ since: Schema.Number }),
	model: Schema.Struct({ now: Schema.NullOr(Schema.Number) }),
	message: Message,
	restore: false,
}).make({
	init: () => ({ now: null }),
	update: { Ticked: ($, { now }) => $.set({ now }) },
	subscriptions: () => [
		Subscription.make(
			'now',
			Stream.tick('1 second').pipe(
				Stream.mapEffect(() => Clock.currentTimeMillis),
				Stream.map((now) => Message.Ticked({ now })),
			),
		),
	],
	view: (h, { now }) =>
		h.time.children(
			now === null ? '' : formatServerUptime(Math.max(0, Math.floor((now - h.props.since) / 1000))),
		),
})
