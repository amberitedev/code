import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html, HtmlCommand } from 'effect/ui/html'
import { Calendar } from 'effect/ui/kit'

import { formatDateTime } from '../../../composables/format-date-time.ts'
import { defineMessages, type VIntl } from '../../../composables/i18n.ts'
import { I18n } from '../../../providers/i18n.ts'

const messages = defineMessages({
	month: { id: 'date-picker.month', defaultMessage: 'Month' },
	year: { id: 'date-picker.year', defaultMessage: 'Year' },
	previousMonth: { id: 'date-picker.previous-month', defaultMessage: 'Previous month' },
	nextMonth: { id: 'date-picker.next-month', defaultMessage: 'Next month' },
})

const NumberField = Html.ref('CalendarNumberField', 'input')

const NumberMessage = UiSchema.TaggedEnum({
	Entered: {},
	Selected: {},
	Typed: { text: Schema.String },
	Stepped: { by: Schema.Literals([-1, 1]) },
	Left: {},
})

const selectNumber = HtmlCommand.select(NumberField, () => NumberMessage.Selected())

const stepClass =
	"absolute right-0 h-1/2 w-3.5 cursor-pointer text-secondary opacity-0 hover:bg-black/10 group-hover/number:opacity-100 after:absolute after:left-0.5 after:border-0 after:border-x-4 after:border-solid after:border-x-transparent after:content-['']"

/**
 * A number in a calendar, with flatpickr's small arrows at its right edge while it is hovered. What
 * is typed stays as typed until the field is left; the owner takes each `Typed` and keeps `value`.
 */
export const CalendarNumber = Html.component({
	name: 'CalendarNumber',
	props: Schema.Struct({
		value: Schema.String,
		label: Schema.String,
		digits: Schema.Number,
		disabled: Schema.optional(Schema.Boolean),
		/** Selects the number when the field is entered, so that typing replaces it. */
		selects: Schema.optional(Schema.Boolean),
		class: Schema.optional(Schema.String),
		inputClass: Schema.optional(Schema.String),
	}),
	model: Schema.NullOr(Schema.String),
	message: NumberMessage,
	events: UiSchema.TaggedEnum({
		Typed: { text: Schema.String },
		Stepped: { by: Schema.Literals([-1, 1]) },
	}),
	restore: false,
}).make({
	init: () => null,
	update: {
		Entered: ($) => ($.props.selects === true ? $.run(selectNumber) : $.model),
		Selected: ($) => $.model,
		Typed: ($, { text }) => {
			const digits = text.replace(/\D/g, '').slice(0, $.props.digits)
			const typed = $.set(digits)
			return digits === '' ? typed : typed.emit({ _tag: 'Typed', text: digits })
		},
		Stepped: ($, { by }) => $.set(null).emit({ _tag: 'Stepped', by }),
		Left: ($) => $.set(null),
	},
	view: (h, typed) => {
		const { disabled = false } = h.props
		const step = (by: -1 | 1, className: string) =>
			h.span
				.attr('aria-hidden', 'true')
				.class(stepClass, className)
				.on('mousedown', () => undefined, { preventDefault: 'always' })
				.on('click', NumberMessage.Stepped({ by }))
		return h.div.class('group/number relative', h.props.class).children(
			h.input
				.ref(NumberField)
				.attrs({ type: 'text', inputmode: 'numeric', 'aria-label': h.props.label })
				.class(
					'!min-h-0 size-full min-w-0 rounded-xl border-0 px-2 text-center font-semibold outline-none',
					h.props.inputClass,
				)
				.disabled(disabled)
				.value(typed ?? h.props.value)
				.on('focus', NumberMessage.Entered())
				.on('click', NumberMessage.Entered())
				.on('input', ({ value }) => NumberMessage.Typed({ text: value }))
				.on('blur', NumberMessage.Left())
				.on(
					'keydown',
					({ key }) =>
						key === 'ArrowUp'
							? NumberMessage.Stepped({ by: 1 })
							: key === 'ArrowDown'
								? NumberMessage.Stepped({ by: -1 })
								: undefined,
					{ preventDefault: true },
				),
			!disabled &&
				step(1, 'top-0 rounded-tr-xl after:top-[26%] after:border-b-4 after:border-b-current'),
			!disabled &&
				step(-1, 'top-1/2 rounded-br-xl after:top-[40%] after:border-t-4 after:border-t-current'),
		)
	},
})

/** How many months `date`'s month is from the year 0. */
export const monthIndex = (date: DateTime.DateTime) =>
	DateTime.getPart(date, 'year') * 12 + DateTime.getPart(date, 'month') - 1

export const monthAt = (index: number) =>
	DateTime.makeUnsafe(Date.UTC(Math.floor(index / 12), ((index % 12) + 12) % 12, 1))

/**
 * The month and year above a month's days, at `index`. Any month can be picked; a year stays between
 * those of `first` and `last`.
 */
export const calendarHeader = <M>(
	h: Html.H<M>,
	{
		key,
		intl,
		index,
		first,
		last,
		onMonth,
	}: {
		readonly key: string
		readonly intl: VIntl
		readonly index: number
		readonly first?: number | undefined
		readonly last: number
		readonly onMonth: (index: number) => M
	},
) => {
	const year = Math.floor(index / 12)
	const lastYear = Math.floor(last / 12)
	const firstYear = first === undefined ? 0 : Math.floor(first / 12)
	const picked = (typed: number) =>
		typed < Math.max(1000, firstYear) || typed > lastYear
			? undefined
			: onMonth(Math.min(last, Math.max(first ?? 0, typed * 12 + (index % 12))))
	return h.div
		.class(
			'relative -top-0.5 mb-1 flex h-10 items-center justify-center gap-2 text-base font-semibold',
		)
		.children(
			h.div.class('relative').children(
				h.select
					.class(
						'h-10 min-w-28 cursor-pointer appearance-none rounded-xl border-0 bg-surface-4 bg-none py-1 pl-3 pr-8 text-base font-semibold text-contrast outline-none hover:bg-surface-5 focus:ring-4 focus:ring-brand-shadow',
					)
					.attr('aria-label', intl.formatMessage(messages.month))
					.value(String(index % 12))
					.on('change', ({ value }) => onMonth(year * 12 + Number(value)))
					.children(
						Array.from({ length: 12 }, (_, month) =>
							h.option
								.key(String(month))
								.attr('value', String(month))
								.children(
									formatDateTime(intl, Date.UTC(2000, month, 1), {
										month: 'long',
										timeZone: 'UTC',
									}),
								),
						),
					),
				ChevronDownIcon(h)
					.attr('aria-hidden', 'true')
					.class(
						'pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2 text-contrast',
					),
			),
			CalendarNumber(h, {
				key,
				props: {
					value: String(year),
					label: intl.formatMessage(messages.year),
					digits: 4,
					disabled: first !== undefined && firstYear === lastYear,
					class: 'h-10 w-[76px]',
					inputClass:
						'bg-surface-4 text-base text-contrast hover:bg-surface-5 focus:ring-4 focus:ring-brand-shadow disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-surface-4',
				},
				onEmit: {
					Typed: ({ text }) => picked(Number(text)),
					Stepped: ({ by }) => picked(year + by),
				},
			}),
		)
}

/** The previous and next month buttons, for the kit Calendar's own parts to finish. */
export const calendarArrow = <M>(h: Html.H<M>, intl: VIntl, side: 'previous' | 'next') =>
	h.button
		.class(
			'absolute z-[3] flex size-10 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-secondary hover:bg-surface-4 hover:text-contrast disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-secondary [&>svg]:size-5 [&>svg]:stroke-[3]',
		)
		.attr(
			'aria-label',
			intl.formatMessage(side === 'previous' ? messages.previousMonth : messages.nextMonth),
		)

const Day = Schema.NullOr(Schema.DateTimeUtc)

const Message = UiSchema.TaggedEnum({
	PickedDay: { date: Schema.DateTimeUtc },
	/** An end of a whole range was pressed, which starts dragging it. */
	PressedDay: { date: Schema.DateTimeUtc },
	Released: {},
	HoveredDay: { date: Schema.DateTimeUtc },
	RequestedMonth: { month: Schema.DateTimeUtc },
})

export const DatePickerEvents = UiSchema.TaggedEnum({
	/** `end` is null while only one end of the range is picked. */
	Changed: { start: Day, end: Day },
})

/** The day the second click makes of the first: the range in order. */
const ordered = (a: DateTime.Utc, b: DateTime.Utc) =>
	DateTime.isLessThan(b, a) ? { start: b, end: a } : { start: a, end: b }

const same = (a: DateTime.Utc | null, b: DateTime.Utc | null) =>
	a !== null && b !== null && DateTime.toEpochMillis(a) === DateTime.toEpochMillis(b)

/** The other end of a whole range, when `date` is one of its ends. */
const otherEnd = (
	{ start, end }: { readonly start: DateTime.Utc | null; readonly end: DateTime.Utc | null },
	date: DateTime.Utc,
) => (same(start, end) ? null : same(date, start) ? end : same(date, end) ? start : null)

const MONTHS = 2

/** The first of the months shown, so that `date`'s month is the last of them. */
const firstShown = (date: DateTime.Utc) => monthAt(monthIndex(date) - (MONTHS - 1))

/**
 * Modrinth's `DatePicker` as its timeframe picker uses it (`mode="range"`, `calendar-only`). Days
 * are midnight UTC, whatever the time zone, as the kit's `Calendar` has them. The owner keeps
 * `start` and `end`.
 */
export const DatePicker = Html.component({
	name: 'DatePicker',
	props: Schema.Struct({
		start: Day,
		end: Day,
		/** Marked with a dot, and the last day that can be picked. */
		today: Schema.DateTimeUtc,
	}),
	model: Schema.Struct({
		month: Schema.DateTimeUtc,
		hovered: Day,
		/** The end of the range that follows the pointer to the next click, and the end that stays. */
		moving: Schema.NullOr(
			Schema.Struct({ endpoint: Schema.DateTimeUtc, anchor: Schema.DateTimeUtc }),
		),
		/** The end that stays while the other one is dragged. */
		dragging: Day,
	}),
	message: Message,
	events: DatePickerEvents,
	reads: { intl: I18n },
	restore: false,
}).make({
	init: ($) => ({
		month: firstShown($.props.end ?? $.props.start ?? $.props.today),
		hovered: null,
		moving: null,
		dragging: null,
	}),
	update: {
		PickedDay: ($, { date }) => {
			const { start, end } = $.props
			const { moving } = $.model
			const picked = $.evolve({ hovered: date, moving: null, dragging: null })
			if (moving !== null)
				return same(date, moving.endpoint)
					? picked
					: picked.emit(DatePickerEvents.Changed(ordered(moving.anchor, date)))
			const anchor = otherEnd({ start, end }, date)
			if (anchor !== null)
				return $.evolve({ hovered: date, moving: { endpoint: date, anchor }, dragging: null })
			return picked.emit(
				DatePickerEvents.Changed(
					start !== null && end === null ? ordered(start, date) : { start: date, end: null },
				),
			)
		},
		PressedDay: ($, { date }) =>
			$.model.moving === null
				? $.evolve({ hovered: date, dragging: otherEnd($.props, date) })
				: $.model,
		Released: ($) => ($.model.dragging === null ? $.model : $.evolve({ dragging: null })),
		HoveredDay: ($, { date }) => {
			const { dragging, hovered } = $.model
			if (same(date, hovered)) return $.model
			const over = $.evolve({ hovered: date })
			return dragging === null ? over : over.emit(DatePickerEvents.Changed(ordered(dragging, date)))
		},
		RequestedMonth: ($, { month }) => $.evolve({ month }),
	},
	view: (h, model) => {
		const { start, end, today } = h.props
		const { dragging, hovered, moving } = model
		const intl = h.reads.intl
		const range =
			moving !== null
				? ordered(moving.anchor, hovered ?? moving.endpoint)
				: start === null
					? null
					: end !== null
						? { start, end }
						: ordered(start, hovered ?? start)
		const grabbing = moving !== null || dragging !== null || (start !== null && end === null)
		return Calendar(h, {
			props: {
				value: end ?? start,
				month: model.month,
				months: MONTHS,
				today,
				max: today,
				locale: intl.locale,
			},
			onEmit: {
				Picked: ({ date }) => Message.PickedDay({ date }),
				RequestedMonth: ({ month }) => Message.RequestedMonth({ month }),
			},
			view: (calendar) =>
				calendar
					.root(h.div.class('relative top-0.5 w-max select-none p-3 text-primary outline-none'))
					.on('pointerup', Message.Released())
					.on('pointerleave', Message.Released())
					.children(
						calendar
							.previous(calendarArrow(h, intl, 'previous').class('left-3.5 top-2.5'))
							.children(ChevronLeftIcon(h).attr('aria-hidden', 'true')),
						calendar
							.next(calendarArrow(h, intl, 'next').class('right-3.5 top-2.5'))
							.children(ChevronRightIcon(h).attr('aria-hidden', 'true')),
						h.div.class('flex gap-3').children(
							calendar.months.map((month, position) => {
								const index = monthIndex(month.month)
								return h.div
									.key(String(position))
									.class('w-[308px]')
									.children(
										month.heading(h.span.class('sr-only')).children(month.title),
										calendarHeader(h, {
											key: `year:${position}`,
											intl,
											index,
											last: monthIndex(today) + position,
											onMonth: (picked) =>
												Message.RequestedMonth({ month: monthAt(picked - position) }),
										}),
										month
											.grid(h.table.class('w-full table-fixed border-separate border-spacing-0'))
											.children(
												h.thead.children(
													h.tr.children(
														calendar.weekdays.map((day, column) =>
															calendar
																.weekday({ element: h.th.key(day.long), index: column })
																.class('h-7 p-0 text-xs font-semibold text-secondary')
																.children(day.short),
														),
													),
												),
												h.tbody.children(
													month.weeks.map((week) => {
														const shown = week.filter((date) => monthIndex(date) === index)
														return h.tr.key(String(DateTime.toEpochMillis(week[0]!))).children(
															week.map((date) => {
																const cell = h.td
																	.key(String(DateTime.toEpochMillis(date)))
																	.class('relative p-0')
																const button = h.button.class(
																	'relative z-[1] flex aspect-square w-full cursor-pointer items-center justify-center rounded-full border-0 p-0 text-sm font-semibold outline-none disabled:opacity-40',
																	dragging === null && 'disabled:cursor-not-allowed',
																)
																// Two months never show the days between them twice.
																if (monthIndex(date) !== index)
																	return month
																		.cell({ element: cell, date })
																		.children(
																			month.day({ element: button, date }).class('invisible'),
																		)
																const isStart = range !== null && same(date, range.start)
																const isEnd = range !== null && same(date, range.end)
																const inside =
																	range !== null &&
																	!isStart &&
																	!isEnd &&
																	DateTime.isLessThan(range.start, date) &&
																	DateTime.isLessThan(date, range.end)
																const banded = inside || (isStart !== isEnd && (isStart || isEnd))
																return month.cell({ element: cell, date }).children(
																	banded &&
																		h.span
																			.attr('aria-hidden', 'true')
																			.class(
																				'absolute inset-y-px bg-button-bgSelected',
																				isStart ? 'left-1/2' : 'left-0',
																				isEnd ? 'right-1/2' : 'right-0',
																				same(date, shown[0] ?? null) && !isStart && 'rounded-l-xl',
																				same(date, shown.at(-1) ?? null) &&
																					!isEnd &&
																					'rounded-r-xl',
																			),
																	month
																		.day({ element: button, date })
																		.class(
																			grabbing
																				? 'enabled:cursor-grabbing'
																				: isStart !== isEnd && 'enabled:cursor-grab',
																			isStart || isEnd
																				? 'bg-brand text-brand-inverted'
																				: inside
																					? 'bg-transparent text-brand'
																					: 'bg-transparent text-primary focus-visible:bg-surface-4 focus-visible:text-contrast',
																			!isStart &&
																				!isEnd &&
																				!inside &&
																				dragging === null &&
																				'enabled:hover:bg-surface-4 enabled:hover:text-contrast',
																		)
																		.on('pointerenter', Message.HoveredDay({ date }))
																		.on('pointerdown', ({ button }) =>
																			button === 0 && isStart !== isEnd && end !== null
																				? Message.PressedDay({ date })
																				: undefined,
																		)
																		.children(
																			calendar.dayNumber(date),
																			same(date, today) &&
																				h.span
																					.attr('aria-hidden', 'true')
																					.class(
																						'absolute bottom-1.5 left-1/2 size-1 -translate-x-1/2 rounded-full',
																						isStart || isEnd ? 'bg-brand-inverted' : 'bg-brand',
																					),
																		),
																)
															}),
														)
													}),
												),
											),
									)
							}),
						),
					),
		})
	},
})
