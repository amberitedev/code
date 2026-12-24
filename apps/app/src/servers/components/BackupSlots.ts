import type { BackupsQueue } from '@amberite/contracts/core'
import { ServerStatCard } from '@amberite/ui/components/servers/ServerStatCard'
import type { Icon } from '@amberite/ui/icons/Icon'
import CalendarClockIcon from '@modrinth/assets/icons/calendar-clock.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import * as Clock from 'effect/Clock'
import * as DateTime from 'effect/DateTime'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

const Message = UiSchema.TaggedEnum({ Ticked: { now: Schema.Number } })

const untilNext = (minutes: number, full: boolean) => {
	if (minutes < 1) return full ? 'Replacing oldest backup soon' : 'Next backup starting soon'
	const hours = Math.floor(minutes / 60)
	const time = hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`
	return full ? `Replaces oldest in ${time}` : `Next in ${time}`
}

/** When the schedule makes its next backup, and whether that one takes the oldest one's place. */
const NextBackup = Html.component({
	name: 'NextBackup',
	props: Schema.Struct({ at: Schema.Number, full: Schema.Boolean }),
	model: Schema.Struct({ now: Schema.NullOr(Schema.Number) }),
	message: Message,
	restore: false,
}).make({
	init: () => ({ now: null }),
	update: { Ticked: ($, { now }) => $.set({ now }) },
	subscriptions: () => [
		Subscription.make(
			'now',
			Stream.tick('30 seconds').pipe(
				Stream.mapEffect(() => Clock.currentTimeMillis),
				Stream.map((now) => Message.Ticked({ now })),
			),
		),
	],
	view: (h, { now }) =>
		h.span.children(
			now === null ? '' : untilNext(Math.floor((h.props.at - now) / 60_000), h.props.full),
		),
})

const COLORS = { blue: 'bg-blue', purple: 'bg-purple' }

const SlotCard = <M>(
	h: Html.H<M>,
	{
		title,
		icon,
		used,
		limit,
		color,
		off = false,
		note,
	}: {
		readonly title: string
		readonly icon: Icon
		readonly used: number
		readonly limit: number
		readonly color: keyof typeof COLORS
		/** It keeps none, so it says that in place of a count. */
		readonly off?: boolean
		readonly note: View.Content<M>
	},
) =>
	ServerStatCard(h, {
		title,
		icon,
		valueContent: off
			? h.span.children('Off')
			: h.span.children(
					h.span.class('tabular-nums').children(String(used)),
					h.span
						.class('ml-1 whitespace-nowrap text-2xl font-semibold')
						.children(` / ${limit} ${limit === 1 ? 'slot' : 'slots'}`),
				),
		children: [
			h.div.class('flex flex-col gap-3').children(
				h.div
					.class('flex h-3 gap-1')
					.attrs({
						role: 'progressbar',
						'aria-label': title,
						'aria-valuemin': '0',
						'aria-valuemax': String(limit),
						'aria-valuenow': String(Math.min(used, limit)),
					})
					.children(
						limit === 0
							? h.div.class('h-full flex-1 rounded-full bg-surface-5')
							: Array.from({ length: limit }, (_, slot) =>
									h.div
										.key(String(slot))
										.class(
											'h-full flex-1 rounded-full',
											COLORS[color],
											slot >= used && 'opacity-30',
										),
								),
					),
				h.div.class('flex flex-wrap items-center gap-2 font-medium text-secondary').children(note),
			),
		],
	})

/** How many of the server's backup slots are taken: the schedule's, and the ones made by hand. */
export const BackupSlots = <M>(
	h: Html.H<M>,
	{ options, autoCount, manualCount, nextAutoBackupAt }: BackupsQueue,
) => {
	const full = autoCount >= options.splitAutomatic
	return h.div.class('grid gap-3 md:grid-cols-2').children(
		SlotCard(h, {
			title: 'Auto backups',
			icon: CalendarClockIcon,
			used: autoCount,
			limit: options.splitAutomatic,
			color: 'blue',
			off: options.splitAutomatic === 0,
			note:
				options.splitAutomatic === 0
					? h.span.children('Turn on auto backups in settings')
					: nextAutoBackupAt === null
						? h.span.children(untilNext(0, full))
						: NextBackup(h, {
								key: 'next',
								props: { at: DateTime.toEpochMillis(nextAutoBackupAt), full },
							}),
		}),
		SlotCard(h, {
			title: 'Manual backups',
			icon: SaveIcon,
			used: manualCount,
			limit: options.splitManual,
			color: 'purple',
			note: h.span.children('Kept until you delete them'),
		}),
	)
}
