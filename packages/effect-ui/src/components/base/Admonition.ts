import './Admonition.css'

import ClockIcon from '@modrinth/assets/icons/clock.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { Schema, Stream } from 'effect'
import { Subscription, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { useFormatDateTime } from '../../composables/format-date-time.ts'
import { useRelativeTime } from '../../composables/how-ago.ts'
import { TooltipMount } from '../../directives/tooltip.ts'
import { I18n } from '../../providers/i18n.ts'
import { getSeverityIcon } from '../../utils/auto-icons.ts'
import { IconButton } from './buttons/IconButton.ts'
import type { ButtonColor } from './buttons/types.ts'

const scoped = 'data-v-99b683a1'

export type AdmonitionType =
	| 'info'
	| 'warning'
	| 'critical'
	| 'success'
	| 'moderation'
	| 'circle-warning'
	| 'neutral'

// Banners get a soft tinted edge; a full-strength colored border is too loud.
const typeClasses: Record<AdmonitionType, string> = {
	info: 'border-[color-mix(in_srgb,var(--color-blue)_40%,transparent)] bg-bg-blue',
	warning: 'border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-bg-orange',
	'circle-warning': 'border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-bg-orange',
	critical: 'border-[color-mix(in_srgb,var(--color-red)_40%,transparent)] bg-bg-red',
	success: 'border-[color-mix(in_srgb,var(--color-green)_40%,transparent)] bg-bg-green',
	moderation: 'border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-bg-orange',
	neutral: 'border-surface-4 bg-surface-3',
}

const iconClasses: Record<AdmonitionType, string> = {
	info: 'text-brand-blue',
	warning: 'text-orange',
	'circle-warning': 'text-orange',
	critical: 'text-brand-red',
	success: 'text-green',
	moderation: 'text-orange',
	neutral: 'text-secondary',
}

const buttonColors: Record<AdmonitionType, ButtonColor | undefined> = {
	info: 'blue',
	warning: 'orange',
	'circle-warning': 'orange',
	critical: 'red',
	success: 'brand',
	moderation: 'orange',
	neutral: undefined,
}

const dismissHoverClasses: Partial<Record<AdmonitionType, string>> = {
	info: 'hover:bg-highlight-blue focus-visible:bg-highlight-blue',
	warning: 'hover:bg-highlight-orange focus-visible:bg-highlight-orange',
	'circle-warning': 'hover:bg-highlight-orange focus-visible:bg-highlight-orange',
	critical: 'hover:bg-highlight-red focus-visible:bg-highlight-red',
	success: 'hover:bg-brand-highlight focus-visible:bg-brand-highlight',
	moderation: 'hover:bg-highlight-orange focus-visible:bg-highlight-orange',
}

const progressTrackClasses: Record<AdmonitionType, string> = {
	info: 'bg-brand-blue/20',
	warning: 'bg-brand-orange/20',
	'circle-warning': 'bg-brand-orange/20',
	critical: 'bg-brand-red/20',
	success: 'bg-brand-highlight',
	moderation: 'bg-brand-orange/20',
	neutral: 'bg-surface-4',
}

const progressFillClasses = {
	info: 'bg-brand-blue',
	warning: 'bg-brand-orange',
	'circle-warning': 'bg-brand-orange',
	critical: 'bg-brand-red',
	success: 'bg-brand',
	blue: 'bg-brand-blue',
	green: 'bg-brand',
	red: 'bg-brand-red',
	neutral: 'bg-surface-5',
	moderation: 'bg-brand-orange',
} as const

const Tick = UiSchema.TaggedEnum({ Ticked: {} })

/** The timestamp beside an Admonition's header, relative to now and kept current each second. */
const AdmonitionTimestamp = Html.component({
	name: 'AdmonitionTimestamp',
	props: Schema.Struct({ timestamp: Schema.String }),
	model: Schema.Number,
	message: Tick,
	reads: { intl: I18n },
}).make({
	init: () => Date.now(),
	update: () => Date.now(),
	subscriptions: () => [
		Subscription.make('now', Stream.tick('1 second').pipe(Stream.as(Tick.Ticked()))),
	],
	view: (h) => {
		const { timestamp } = h.props
		const tooltip = useFormatDateTime(h.reads.intl, { dateStyle: 'long', timeStyle: 'short' })(
			timestamp,
		)
		return h.span
			.attr(scoped, '')
			.class('flex items-center gap-1.5 text-base font-medium leading-normal text-secondary')
			.onMount(TooltipMount({ text: tooltip }))
			.children(
				ClockIcon(h).attr(scoped, '').class('size-4'),
				` ${useRelativeTime(h.reads.intl)(timestamp)}`,
			)
	},
})

export interface AdmonitionOptions<M, R> {
	readonly type?: AdmonitionType
	readonly header?: string
	readonly body?: string
	readonly inlineActions?: boolean
	readonly showActionsUnderneath?: boolean
	readonly dismissible?: boolean
	readonly onDismiss?: M | undefined
	/** From 0 to 1: a bar along the bottom edge. */
	readonly progress?: number | undefined
	readonly progressColor?: 'info' | 'warning' | 'critical' | 'success' | 'blue' | 'green' | 'red'
	readonly waiting?: boolean
	/** A Date, an ISO string, or a millisecond Unix timestamp. */
	readonly timestamp?: Date | string | number | undefined
	readonly centerContent?: boolean
	/** Replaces the severity icon; gets the classes the default icon had. */
	readonly icon?: ((iconClass: string) => View.Content<M, R>) | undefined
	/** Replaces `header`, as the old `header` slot. */
	readonly headerContent?: View.Children<M, R>
	/** Replaces `body`, as the old default slot. */
	readonly children?: View.Children<M, R>
	readonly actions?: View.Children<M, R>
	readonly topRightActions?: View.Children<M, R>
}

/**
 * A tinted banner with a severity icon: `Admonition(h, { type: 'warning', header, body })`.
 * Chain classes onto the result.
 */
export const Admonition = <M, R = never>(
	h: Html.H<M>,
	{
		type = 'info',
		header = '',
		body = '',
		inlineActions = false,
		showActionsUnderneath = false,
		dismissible = false,
		onDismiss,
		progress,
		progressColor,
		waiting = false,
		timestamp,
		centerContent = false,
		icon,
		headerContent,
		children,
		actions,
		topRightActions,
	}: AdmonitionOptions<M, R>,
) => {
	const normalizedProgress = Math.min(Math.max(progress ?? 0, 0), 1)
	const normalizedTimestamp =
		timestamp == null
			? null
			: timestamp instanceof Date
				? timestamp.toISOString()
				: typeof timestamp === 'number'
					? new Date(timestamp).toISOString()
					: timestamp
	const hasActions = actions !== undefined
	const inline = inlineActions && !showActionsUnderneath && hasActions
	const iconClass = `h-6 w-6 flex-none ${iconClasses[type]}`
	const dismissHover = dismissHoverClasses[type]
	const dismiss = IconButton(h, {
		label: 'Dismiss',
		type: 'quiet',
		color: buttonColors[type],
		interaction: dismissHover ? 'none' : undefined,
		nativeType: 'button',
	})
		.attr(scoped, '')
		.class(dismissHover)
		.children(XIcon(h).attr(scoped, ''))

	return h.div
		.attr(scoped, '')
		.class(
			'relative grid grid-cols-[1.5rem_minmax(0,1fr)_auto] gap-x-2 rounded-2xl border border-solid p-4 text-contrast',
			centerContent ? 'items-center' : 'items-start',
			progress != null && 'overflow-hidden pb-5',
			typeClasses[type],
		)
		.children(
			icon ? icon(iconClass) : getSeverityIcon(type)(h).attr(scoped, '').class(iconClass),
			h.div
				.attr(scoped, '')
				.class(
					'col-start-2 min-w-0',
					inline
						? `flex flex-wrap gap-x-4 gap-y-3 ${centerContent ? 'items-center' : 'items-start'}`
						: 'flex flex-1 flex-col gap-2',
				)
				.children(
					h.div
						.attr(scoped, '')
						.class('flex min-w-0 flex-1 flex-col gap-2', inline && 'admonition-inline-content')
						.children(
							(header || headerContent !== undefined || normalizedTimestamp) &&
								h.div
									.attr(scoped, '')
									.class('flex flex-wrap items-center gap-2 text-lg font-semibold leading-6')
									.children(
										headerContent ?? header,
										normalizedTimestamp &&
											AdmonitionTimestamp(h, { props: { timestamp: normalizedTimestamp } }),
									),
							(children !== undefined || body) &&
								h.div
									.attr(scoped, '')
									.class('font-normal text-contrast/85 leading-tight')
									.children(children ?? body),
						),
					inline
						? h.div
								.key('inline-actions')
								.attr(scoped, '')
								.class('ml-auto flex shrink-0 items-center justify-end self-center')
								.children(actions)
						: (showActionsUnderneath || hasActions) &&
								h.div.key('actions').attr(scoped, '').class('mt-2').children(actions),
				),
			(topRightActions !== undefined || dismissible) &&
				h.div
					.attr(scoped, '')
					.class('col-start-3 row-start-1 flex shrink-0 items-center gap-2 self-start')
					.children(
						topRightActions,
						dismissible && (onDismiss === undefined ? dismiss : dismiss.on('click', onDismiss)),
					),
			progress != null &&
				h.div
					.attr(scoped, '')
					.class('absolute inset-x-0 bottom-0 h-1 overflow-hidden', progressTrackClasses[type])
					.attrs({
						role: 'progressbar',
						'aria-valuenow': waiting ? undefined : String(Math.round(normalizedProgress * 100)),
						'aria-valuemin': '0',
						'aria-valuemax': '100',
					})
					.children(
						h.div
							.attr(scoped, '')
							.class(
								'h-full rounded-r-full transition-[width] duration-200 ease-in-out',
								progressFillClasses[progressColor ?? type],
								waiting && 'admonition-progress--waiting',
							)
							.style({ width: waiting ? undefined : `${normalizedProgress * 100}%` }),
					),
		)
}
