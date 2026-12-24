import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Calendar } from 'effect/ui/kit'

import { formatDateTime } from '../../../composables/format-date-time.ts'
import { defineMessages } from '../../../composables/i18n.ts'
import { I18n } from '../../../providers/i18n.ts'

const messages = defineMessages({
	month: { id: 'date-picker.month', defaultMessage: 'Month' },
	year: { id: 'date-picker.year', defaultMessage: 'Year' },
	previousMonth: { id: 'date-picker.previous-month', defaultMessage: 'Previous month' },
	nextMonth: { id: 'date-picker.next-month', defaultMessage: 'Next month' },
})

const Day = Schema.NullOr(Schema.DateTimeUtc)

const Message = UiSchema.TaggedEnum({
	PickedDay: { date: Schema.DateTimeUtc },
	HoveredDay: { date: Day },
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

const monthIndex = (date: DateTime.Utc) =>
	DateTime.getPartUtc(date, 'year') * 12 + DateTime.getPartUtc(date, 'month') - 1

const monthAt = (index: number) =>
	DateTime.makeUnsafe(Date.UTC(Math.floor(index / 12), ((index % 12) + 12) % 12, 1))

const MONTHS = 2

/** The first of the months shown, so that `date`'s month is the last of them. */
const firstShown = (date: DateTime.Utc) => monthAt(monthIndex(date) - (MONTHS - 1))

/**
 * Modrinth's `DatePicker` as its timeframe picker uses it (`mode="range"`, `calendar-only`): two
 * months side by side to pick a range of days in. A click starts a range and the next one ends it;
 * a click on either end of a whole range picks that end again. Days are midnight UTC, whatever the
 * time zone, as the kit's `Calendar` has them. The owner keeps `start` and `end`.
 */
export const DatePicker = Html.component({
	name: 'DatePicker',
	props: Schema.Struct({
		start: Day,
		end: Day,
		/** Marked with a dot, and the last day that can be picked. */
		today: Schema.DateTimeUtc,
	}),
	model: Schema.Struct({ month: Schema.DateTimeUtc, hovered: Day }),
	message: Message,
	events: DatePickerEvents,
	reads: { intl: I18n },
	restore: false,
}).make({
	init: ($) => ({
		month: firstShown($.props.end ?? $.props.start ?? $.props.today),
		hovered: null,
	}),
	update: {
		PickedDay: ($, { date }) => {
			const { start, end } = $.props
			const picked =
				start !== null && end !== null
					? // One end of a whole range is let go: the other stays, waiting for its new end.
						{ start: same(date, start) ? end : same(date, end) ? start : date, end: null }
					: start !== null
						? ordered(start, date)
						: { start: date, end: null }
			return $.evolve({ hovered: date }).emit(DatePickerEvents.Changed(picked))
		},
		HoveredDay: ($, { date }) =>
			same(date, $.model.hovered) ? $.model : $.evolve({ hovered: date }),
		// Never past the month that holds the last day that can be picked.
		RequestedMonth: ($, { month }) => {
			const last = firstShown($.props.today)
			return $.evolve({ month: DateTime.isLessThan(last, month) ? last : month })
		},
	},
	view: (h, model) => {
		const { start, end, today } = h.props
		const intl = h.reads.intl
		const range =
			start === null ? null : end !== null ? { start, end } : ordered(start, model.hovered ?? start)
		const monthNames = Array.from({ length: 12 }, (_, month) =>
			formatDateTime(intl, Date.UTC(2000, month, 1), { month: 'long', timeZone: 'UTC' }),
		)
		const arrowClass =
			'absolute top-3 z-[1] flex size-10 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-secondary hover:bg-surface-4 hover:text-contrast disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-secondary [&>svg]:size-5'
		const headerFieldClass =
			'h-10 cursor-pointer rounded-xl border-0 bg-surface-4 px-3 text-base font-semibold text-contrast outline-none hover:bg-surface-5 focus-visible:ring-4 focus-visible:ring-brand-shadow'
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
					.root(h.div.class('relative w-max select-none p-3 text-primary outline-none'))
					.on('pointerleave', Message.HoveredDay({ date: null }))
					.children(
						calendar
							.previous(
								h.button
									.class(arrowClass, 'left-3')
									.attr('aria-label', intl.formatMessage(messages.previousMonth)),
							)
							.children(ChevronLeftIcon(h).attr('aria-hidden', 'true')),
						calendar
							.next(
								h.button
									.class(arrowClass, 'right-3')
									.attr('aria-label', intl.formatMessage(messages.nextMonth)),
							)
							.children(ChevronRightIcon(h).attr('aria-hidden', 'true')),
						h.div.class('flex gap-3').children(
							calendar.months.map((month, position) => {
								const index = monthIndex(month.month)
								const year = Math.floor(index / 12)
								return h.div
									.key(String(position))
									.class('w-[308px]')
									.children(
										month.heading(h.span.class('sr-only')).children(month.title),
										h.div.class('mb-1 flex h-10 items-center justify-center gap-2').children(
											h.select
												.class(headerFieldClass, 'min-w-28')
												.attr('aria-label', intl.formatMessage(messages.month))
												.value(String(index % 12))
												.on('change', ({ value }) =>
													Message.RequestedMonth({
														month: monthAt(year * 12 + Number(value) - position),
													}),
												)
												.children(
													monthNames.map((name, each) =>
														h.option.key(String(each)).attr('value', String(each)).children(name),
													),
												),
											h.input
												.attrs({
													type: 'number',
													min: '1970',
													max: String(DateTime.getPartUtc(today, 'year')),
													'aria-label': intl.formatMessage(messages.year),
												})
												.class(headerFieldClass, '!min-h-0 w-[84px] !cursor-text text-center')
												.value(String(year))
												.on('change', ({ value }) => {
													const typed = Number.parseInt(value, 10)
													return typed >= 1970
														? Message.RequestedMonth({
																month: monthAt(typed * 12 + (index % 12) - position),
															})
														: undefined
												}),
										),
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
																	'relative z-[1] flex aspect-square w-full cursor-pointer items-center justify-center rounded-full border-0 p-0 text-sm font-semibold outline-none disabled:cursor-not-allowed disabled:opacity-40',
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
																				'absolute inset-y-0 bg-button-bgSelected',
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
																			isStart || isEnd
																				? 'bg-brand text-brand-inverted'
																				: inside
																					? 'bg-transparent text-brand'
																					: 'bg-transparent text-primary enabled:hover:bg-surface-4 enabled:hover:text-contrast focus-visible:bg-surface-4 focus-visible:text-contrast',
																		)
																		.on('pointerenter', Message.HoveredDay({ date }))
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
