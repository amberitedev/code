import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import MinusIcon from '@modrinth/assets/icons/minus.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Popover } from 'effect/ui/kit'

import { formatDateTime } from '../../composables/format-date-time.ts'
import { defineMessages, type VIntl } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'
import { Button } from './buttons/Button.ts'
import { ButtonFrame } from './buttons/ButtonFrame.ts'
import { DatePicker } from './inputs/DatePicker.ts'

const messages = defineMessages({
	today: { id: 'time-frame-picker.option.today', defaultMessage: 'Today' },
	yesterday: { id: 'time-frame-picker.option.yesterday', defaultMessage: 'Yesterday' },
	last7Days: { id: 'time-frame-picker.option.last-7-days', defaultMessage: 'Last 7 days' },
	last14Days: { id: 'time-frame-picker.option.last-14-days', defaultMessage: 'Last 14 days' },
	last30Days: { id: 'time-frame-picker.option.last-30-days', defaultMessage: 'Last 30 days' },
	last90Days: { id: 'time-frame-picker.option.last-90-days', defaultMessage: 'Last 90 days' },
	last180Days: { id: 'time-frame-picker.option.last-180-days', defaultMessage: 'Last 180 days' },
	yearToDate: { id: 'time-frame-picker.option.year-to-date', defaultMessage: 'Year to date' },
	allTime: { id: 'time-frame-picker.option.all-time', defaultMessage: 'All time' },
	hours: { id: 'time-frame-picker.unit.hours', defaultMessage: 'hours' },
	days: { id: 'time-frame-picker.unit.days', defaultMessage: 'days' },
	weeks: { id: 'time-frame-picker.unit.weeks', defaultMessage: 'weeks' },
	months: { id: 'time-frame-picker.unit.months', defaultMessage: 'months' },
	lastTimeframe: {
		id: 'time-frame-picker.last-timeframe',
		defaultMessage:
			'In the last {amount} {unit, select, hours {{amount, plural, one {hour} other {hours}}} days {{amount, plural, one {day} other {days}}} weeks {{amount, plural, one {week} other {weeks}}} months {{amount, plural, one {month} other {months}}} other {days}}',
	},
	lastTimeframePrefix: {
		id: 'time-frame-picker.last-timeframe-prefix',
		defaultMessage: 'In the last',
	},
	customRange: {
		id: 'time-frame-picker.custom-range',
		defaultMessage: 'Custom fixed date range...',
	},
	clearRange: { id: 'time-frame-picker.clear-range', defaultMessage: 'Clear' },
	cancel: { id: 'time-frame-picker.cancel', defaultMessage: 'Cancel' },
	apply: { id: 'time-frame-picker.apply', defaultMessage: 'Apply' },
	emptyRange: { id: 'time-frame-picker.empty-range', defaultMessage: 'No date range selected.' },
	selectingRange: { id: 'time-frame-picker.selecting-range', defaultMessage: 'Selecting' },
	selectedRange: { id: 'time-frame-picker.selected-range', defaultMessage: 'Selected' },
	selectTimeframe: {
		id: 'time-frame-picker.select-timeframe',
		defaultMessage: 'Select timeframe',
	},
	decreaseAmount: {
		id: 'time-frame-picker.decrease-amount',
		defaultMessage: 'Decrease timeframe amount',
	},
	increaseAmount: {
		id: 'time-frame-picker.increase-amount',
		defaultMessage: 'Increase timeframe amount',
	},
	timeframeAmount: { id: 'time-frame-picker.timeframe-amount', defaultMessage: 'Timeframe amount' },
	timeframeUnit: { id: 'time-frame-picker.timeframe-unit', defaultMessage: 'Timeframe unit' },
})

const PRESETS = [
	'today',
	'yesterday',
	'last_7_days',
	'last_14_days',
	'last_30_days',
	'last_90_days',
	'last_180_days',
	'year_to_date',
	'all_time',
] as const
const UNITS = ['hours', 'days', 'weeks', 'months'] as const

const TimeFramePreset = Schema.Literals(PRESETS)
const TimeFrameUnit = Schema.Literals(UNITS)
type TimeFrameUnit = typeof TimeFrameUnit.Type

const presetMessages = {
	today: messages.today,
	yesterday: messages.yesterday,
	last_7_days: messages.last7Days,
	last_14_days: messages.last14Days,
	last_30_days: messages.last30Days,
	last_90_days: messages.last90Days,
	last_180_days: messages.last180Days,
	year_to_date: messages.yearToDate,
	all_time: messages.allTime,
} satisfies Record<typeof TimeFramePreset.Type, unknown>

/** What "In the last" starts from after a preset. */
const presetDays: Partial<Record<typeof TimeFramePreset.Type, number>> = {
	today: 1,
	yesterday: 1,
	last_7_days: 7,
	last_14_days: 14,
	last_30_days: 30,
	last_90_days: 90,
	last_180_days: 180,
}

/** A stretch of time to narrow a list to. */
export const TimeFrame = Schema.TaggedUnion({
	Preset: { preset: TimeFramePreset },
	Last: { amount: Schema.Number, unit: TimeFrameUnit },
	/** Whole days, both included, each at midnight UTC whatever the time zone. */
	Range: { start: Schema.DateTimeUtc, end: Schema.DateTimeUtc },
})
export type TimeFrame = typeof TimeFrame.Type

const sameTimeFrame = Schema.toEquivalence(TimeFrame)

const Day = Schema.NullOr(Schema.DateTimeUtc)

const Message = UiSchema.TaggedEnum({
	Opened: {},
	Closed: {},
	PickedPreset: { preset: TimeFramePreset },
	/** The "In the last" row was touched, which picks it. */
	PickedLast: {},
	TypedAmount: { text: Schema.String },
	SteppedAmount: { by: Schema.Literals([-1, 1]) },
	LeftAmount: {},
	PickedUnit: { unit: TimeFrameUnit },
	OpenedRange: {},
	ChangedRange: { start: Day, end: Day },
	ClearedRange: {},
	CancelledRange: {},
	AppliedRange: {},
})

export const TimeFramePickerEvents = UiSchema.TaggedEnum({ Changed: { value: TimeFrame } })

const Model = Schema.Struct({
	open: Schema.Boolean,
	/** The calendar shows instead of the options. */
	picking: Schema.Boolean,
	/** What closing the menu applies. */
	draft: TimeFrame,
	/** The "In the last" fields, as typed. */
	amount: Schema.String,
	unit: TimeFrameUnit,
	start: Day,
	end: Day,
	/** How often the range was cleared: each time, the calendar starts over at today. */
	cleared: Schema.Number,
})

const amountOf = (text: string) => {
	const amount = Math.floor(Number(text))
	return Number.isFinite(amount) ? Math.max(1, amount) : 1
}

/** The fields as `value` leaves them. */
const drafted = (value: TimeFrame) => ({
	picking: false,
	draft: value,
	amount: String(
		value._tag === 'Last'
			? value.amount
			: ((value._tag === 'Preset' ? presetDays[value.preset] : undefined) ?? 30),
	),
	unit: value._tag === 'Last' ? value.unit : ('days' as const),
	start: value._tag === 'Range' ? value.start : null,
	end: value._tag === 'Range' ? value.end : null,
})

const today = () =>
	DateTime.removeTime(
		DateTime.makeZonedUnsafe(DateTime.nowUnsafe(), { timeZone: DateTime.zoneMakeLocal() }),
	)

/** The first day of the last `amount` units, for the calendar to start from. */
const daysAgo = (amount: number, unit: TimeFrameUnit) =>
	DateTime.removeTime(
		DateTime.subtract(
			DateTime.makeZonedUnsafe(DateTime.nowUnsafe(), { timeZone: DateTime.zoneMakeLocal() }),
			{ [unit]: amount },
		),
	)

const day = (
	intl: VIntl,
	date: DateTime.Utc,
	month: 'long' | 'short',
	year: 'numeric' | undefined = 'numeric',
) =>
	formatDateTime(intl, DateTime.toEpochMillis(date), {
		month,
		day: 'numeric',
		year,
		timeZone: 'UTC',
	})

const isOneDay = (start: DateTime.Utc, end: DateTime.Utc) =>
	DateTime.toEpochMillis(start) === DateTime.toEpochMillis(end)

/** "Last 7 days", "In the last 3 hours" or "December 1 - December 24, 2026". */
const timeFrameLabel = (intl: VIntl, value: TimeFrame) =>
	TimeFrame.match(value, {
		Preset: ({ preset }) => intl.formatMessage(presetMessages[preset]),
		Last: ({ amount, unit }) => intl.formatMessage(messages.lastTimeframe, { amount, unit }),
		Range: ({ start, end }) => {
			if (isOneDay(start, end)) return day(intl, start, 'long')
			const year = DateTime.getPartUtc(start, 'year')
			return year === DateTime.getPartUtc(end, 'year')
				? `${day(intl, start, 'long', undefined)} - ${day(intl, end, 'long', undefined)}, ${year}`
				: `${day(intl, start, 'long')} - ${day(intl, end, 'long')}`
		},
	})

const stepClass =
	'flex size-8 cursor-pointer items-center justify-center border-0 bg-transparent p-0 text-secondary transition-colors hover:text-contrast [&>svg]:size-4'

/**
 * Modrinth's `TimeFramePicker`: a button showing the timeframe that opens the presets, "In the last"
 * with an amount and a unit, and a calendar for fixed days. Closing the menu applies what was picked
 * in it, except in the calendar, which has its own Apply. The owner keeps `value`.
 */
export const TimeFramePicker = Html.component({
	name: 'TimeFramePicker',
	props: Schema.Struct({
		value: TimeFrame,
		/** Classes for the button, such as its width. */
		class: Schema.optional(Schema.String),
	}),
	model: Model,
	message: Message,
	events: TimeFramePickerEvents,
	reads: { intl: I18n },
	restore: false,
}).make({
	init: ($) => ({ open: false, cleared: 0, ...drafted($.props.value) }),
	update: {
		Opened: ($) => $.evolve({ open: true, ...drafted($.props.value) }),
		Closed: ($) => {
			const { picking, draft } = $.model
			const closed = $.evolve({ open: false })
			return picking || sameTimeFrame(draft, $.props.value)
				? closed
				: closed.emit(TimeFramePickerEvents.Changed({ value: draft }))
		},
		PickedPreset: ($, { preset }) => {
			const value = TimeFrame.make({ _tag: 'Preset', preset })
			const closed = $.evolve({ open: false, ...drafted(value) })
			return sameTimeFrame(value, $.props.value)
				? closed
				: closed.emit(TimeFramePickerEvents.Changed({ value }))
		},
		PickedLast: ($) =>
			$.evolve({
				draft: { _tag: 'Last', amount: amountOf($.model.amount), unit: $.model.unit },
			}),
		TypedAmount: ($, { text }) =>
			$.evolve({
				amount: text,
				draft: { _tag: 'Last', amount: amountOf(text), unit: $.model.unit },
			}),
		SteppedAmount: ($, { by }) => {
			const amount = Math.max(1, amountOf($.model.amount) + by)
			return $.evolve({
				amount: String(amount),
				draft: { _tag: 'Last', amount, unit: $.model.unit },
			})
		},
		LeftAmount: ($) => $.evolve({ amount: String(amountOf($.model.amount)) }),
		PickedUnit: ($, { unit }) =>
			$.evolve({ unit, draft: { _tag: 'Last', amount: amountOf($.model.amount), unit } }),
		OpenedRange: ($) => {
			const { draft } = $.model
			return $.evolve({
				picking: true,
				...(draft._tag === 'Last'
					? { start: daysAgo(draft.amount, draft.unit), end: today() }
					: draft._tag === 'Range'
						? { start: draft.start, end: draft.end }
						: { start: null, end: null }),
			})
		},
		ChangedRange: ($, { start, end }) => $.evolve({ start, end }),
		ClearedRange: ($) => $.evolve({ start: null, end: null, cleared: $.model.cleared + 1 }),
		CancelledRange: ($) => $.evolve(drafted($.props.value)),
		AppliedRange: ($) => {
			const { start, end } = $.model
			if (start === null || end === null) return $.model
			const value = TimeFrame.make({ _tag: 'Range', start, end })
			return $.evolve({ open: false, ...drafted(value) }).emit(
				TimeFramePickerEvents.Changed({ value }),
			)
		},
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage
		const label = timeFrameLabel(intl, model.open && !model.picking ? model.draft : h.props.value)
		const last = model.draft._tag === 'Last'

		const options = () => [
			h.div
				.class('flex max-h-[500px] min-h-0 flex-col overflow-y-auto')
				.attrs({ role: 'group', 'aria-label': t(messages.selectTimeframe) })
				.children(
					PRESETS.map((preset) => {
						const selected = model.draft._tag === 'Preset' && model.draft.preset === preset
						return h.button
							.key(preset)
							.attrs({ type: 'button', 'aria-pressed': selected ? 'true' : 'false' })
							.class(
								'flex w-full shrink-0 cursor-pointer items-center gap-2.5 border-0 px-4 py-3 text-left text-base font-semibold leading-tight outline-none transition-all duration-150',
								selected
									? 'bg-button-bgSelected text-brand'
									: 'bg-surface-4 text-primary hover:brightness-115 focus-visible:brightness-115',
							)
							.on('click', Message.PickedPreset({ preset }))
							.children(t(presetMessages[preset]))
					}),
				),
			h.div
				.class(
					'flex shrink-0 flex-col border-0 border-t border-solid border-surface-5 bg-surface-4 text-sm font-semibold',
				)
				.children(
					h.div
						.class('flex items-center gap-2.5 px-3 py-2.5', last && 'bg-button-bgSelected')
						.children(
							h.span
								.class('shrink-0', last ? 'text-brand' : 'text-primary')
								.children(t(messages.lastTimeframePrefix)),
							h.div
								.class(
									'flex h-8 shrink-0 items-center overflow-hidden rounded-lg border border-solid border-surface-5 bg-surface-3',
								)
								.children(
									h.button
										.attrs({ type: 'button', 'aria-label': t(messages.decreaseAmount) })
										.class(stepClass, 'border-r border-solid border-surface-5')
										.on('click', Message.SteppedAmount({ by: -1 }))
										.children(MinusIcon(h).attr('aria-hidden', 'true')),
									h.input
										.attrs({
											type: 'number',
											min: '1',
											step: '1',
											'aria-label': t(messages.timeframeAmount),
										})
										.class(
											'h-8 !min-h-0 w-12 !border-0 !bg-transparent !px-1 !py-0 text-center text-sm font-semibold text-primary [appearance:textfield] !shadow-none !outline-none [&::-webkit-inner-spin-button]:appearance-none',
										)
										.value(model.amount)
										.on('focus', Message.PickedLast())
										.on('input', ({ value }) => Message.TypedAmount({ text: value }))
										.on('blur', Message.LeftAmount())
										.on('keydown', ({ key }) => (key === 'Enter' ? Message.Closed() : undefined)),
									h.button
										.attrs({ type: 'button', 'aria-label': t(messages.increaseAmount) })
										.class(stepClass, 'border-l border-solid border-surface-5')
										.on('click', Message.SteppedAmount({ by: 1 }))
										.children(PlusIcon(h).attr('aria-hidden', 'true')),
								),
							h.select
								.attr('aria-label', t(messages.timeframeUnit))
								.class(
									'h-8 cursor-pointer rounded-lg border border-solid border-surface-5 bg-surface-3 px-2 text-sm font-semibold text-primary outline-none transition-[box-shadow,color] focus:text-contrast focus:ring-4 focus:ring-brand-shadow',
								)
								.value(model.unit)
								.on('change', ({ value }) => {
									const unit = UNITS.find((each) => each === value)
									return unit && Message.PickedUnit({ unit })
								})
								.children(
									UNITS.map((unit) =>
										h.option.key(unit).attr('value', unit).children(t(messages[unit])),
									),
								),
						),
					h.button
						.attr('type', 'button')
						.class(
							'flex cursor-pointer items-center border-0 border-t border-solid border-surface-5 bg-transparent p-3 text-left text-sm font-semibold text-primary transition-colors hover:bg-surface-5',
						)
						.on('click', Message.OpenedRange())
						.children(t(messages.customRange)),
				),
		]

		const calendar = () => {
			const { start, end } = model
			return h.div
				.class('flex flex-col rounded-2xl border border-solid border-surface-5 bg-surface-3 pt-1')
				.children(
					DatePicker(h, {
						key: `range:${model.cleared}`,
						props: { start, end, today: today() },
						onEmit: { Changed: ({ start, end }) => Message.ChangedRange({ start, end }) },
					}),
					h.div.class('flex items-center justify-between gap-3 p-4 pt-1').children(
						start === null
							? h.span.class('text-base font-normal text-primary').children(t(messages.emptyRange))
							: h.div
									.class('flex items-center gap-1.5 text-base')
									.children(
										h.span
											.class('font-normal text-primary')
											.children(
												`${t(end === null ? messages.selectingRange : messages.selectedRange)}:`,
											),
										h.span
											.class('font-medium text-contrast')
											.children(
												end === null
													? `${day(intl, start, 'short')} -`
													: isOneDay(start, end)
														? day(intl, start, 'short')
														: `${day(intl, start, 'short')} - ${day(intl, end, 'short')}`,
											),
										end !== null &&
											h.button
												.attr('type', 'button')
												.class(
													'ml-1 cursor-pointer border-0 bg-transparent p-0 text-base font-normal text-primary underline',
												)
												.on('click', Message.ClearedRange())
												.children(t(messages.clearRange)),
									),
						h.div.class('flex items-center gap-2').children(
							Button(h, { type: 'outlined' })
								.on('click', Message.CancelledRange())
								.children(t(messages.cancel)),
							Button(h, { type: 'colored', color: 'brand', disabled: end === null })
								.on('click', Message.AppliedRange())
								.children(t(messages.apply)),
						),
					),
				)
		}

		return Popover(h, {
			props: {
				open: model.open,
				side: 'bottom',
				align: 'start',
				sideOffset: 8,
				collisionPadding: 8,
			},
			onEmit: {
				RequestedOpen: () => Message.Opened(),
				RequestedClose: () => Message.Closed(),
				Settled: () => undefined,
			},
			view: (popover) =>
				h.span.class('contents').children(
					ButtonFrame(popover.trigger({ element: h.button }), { size: 'lg' })
						.class(
							'!justify-between overflow-hidden !rounded-[14px] !bg-surface-4 !pl-4 !pr-3 text-left',
							h.props.class,
						)
						.children(
							h.span.class('min-w-0 truncate font-semibold leading-tight').children(label),
							ChevronLeftIcon(h)
								.attr('aria-hidden', 'true')
								.class(
									'size-5 shrink-0 text-primary transition-transform duration-150',
									model.open && popover.side !== 'top' ? 'rotate-90' : '-rotate-90',
								),
						),
					popover.portal(h.div)?.children(
						popover
							.positioner(
								h.div
									.key('positioner')
									.class('z-[100005] m-0 overflow-visible border-0 bg-transparent p-0'),
							)
							.children(
								popover
									.popup(
										h.div.class(
											'floating-expand data-[side=top]:[--floating-expand-origin:bottom] flex max-h-[calc(100vh-1rem)] w-(--anchor-width) flex-col outline-none',
											model.picking
												? '-mt-1 min-w-[41.25rem] overflow-y-auto border-0 bg-transparent pb-2'
												: 'min-w-80 overflow-hidden rounded-[14px] border border-solid border-surface-5 bg-surface-4 shadow-2xl data-[side=top]:shadow-[0_-25px_50px_-12px_rgb(0,0,0,0.25)]',
										),
									)
									.attr('aria-label', t(messages.selectTimeframe))
									.children(model.picking ? calendar() : options()),
							),
					),
				),
		})
	},
})
