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
	month: { id: 'date-time-picker.month', defaultMessage: 'Month' },
	year: { id: 'date-time-picker.year', defaultMessage: 'Year' },
	previousMonth: { id: 'date-time-picker.previous-month', defaultMessage: 'Previous month' },
	nextMonth: { id: 'date-time-picker.next-month', defaultMessage: 'Next month' },
	hour: { id: 'date-time-picker.hour', defaultMessage: 'Hour' },
	minute: { id: 'date-time-picker.minute', defaultMessage: 'Minute' },
	halfOfDay: { id: 'date-time-picker.half-of-day', defaultMessage: 'AM or PM' },
})

const Message = UiSchema.TaggedEnum({
	PickedDay: { date: Schema.DateTimeUtc },
	RequestedMonth: { month: Schema.DateTimeUtc },
	ChangedTime: { hour: Schema.Number, minute: Schema.Number },
})

export const DateTimePickerEvents = UiSchema.TaggedEnum({
	/** The new moment, in milliseconds. A day keeps the time and a time keeps the day. */
	Changed: { value: Schema.Number },
})

/** A moment in this computer's time zone, whose parts are the day and time a person reads. */
const local = (millis: number) =>
	DateTime.setZone(DateTime.makeUnsafe(millis), DateTime.zoneMakeLocal())

const monthIndex = (date: DateTime.DateTime) =>
	DateTime.getPart(date, 'year') * 12 + DateTime.getPart(date, 'month') - 1

const monthAt = (index: number) =>
	DateTime.makeUnsafe(Date.UTC(Math.floor(index / 12), index % 12, 1))

/**
 * Modrinth's `DatePicker` with `enable-time` and `calendar-only`: one month to pick a day in, with
 * the time under it. It offers the days from `min` to `max`; a time outside them can still be
 * typed, so the owner checks the value. The owner keeps `value`.
 */
export const DateTimePicker = Html.component({
	name: 'DateTimePicker',
	props: Schema.Struct({ value: Schema.Number, min: Schema.Number, max: Schema.Number }),
	model: Schema.Struct({ month: Schema.DateTimeUtc }),
	message: Message,
	events: DateTimePickerEvents,
	reads: { intl: I18n },
	restore: false,
}).make({
	init: ({ props }) => ({ month: monthAt(monthIndex(local(props.value))) }),
	update: {
		PickedDay: ($, { date }) => {
			const { year, month, day } = DateTime.toPartsUtc(date)
			const value = DateTime.setParts(local($.props.value), { year, month, day })
			return $.emit(DateTimePickerEvents.Changed({ value: DateTime.toEpochMillis(value) }))
		},
		RequestedMonth: ($, { month }) => {
			const index = monthIndex(month)
			const first = monthIndex(local($.props.min))
			const last = monthIndex(local($.props.max))
			return $.evolve({ month: monthAt(Math.min(last, Math.max(first, index))) })
		},
		ChangedTime: ($, { hour, minute }) => {
			const value = DateTime.setParts(local($.props.value), { hour, minute })
			return $.emit(DateTimePickerEvents.Changed({ value: DateTime.toEpochMillis(value) }))
		},
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage
		const value = local(h.props.value)
		const min = local(h.props.min)
		const max = local(h.props.max)
		const { hour, minute } = DateTime.toParts(value)
		const shown = monthIndex(model.month)
		const year = Math.floor(shown / 12)
		const minYear = DateTime.getPart(min, 'year')
		const maxYear = DateTime.getPart(max, 'year')
		const months = Array.from({ length: 12 }, (_, month) => month).filter((month) => {
			const index = year * 12 + month
			return index >= monthIndex(min) && index <= monthIndex(max)
		})
		const arrowClass =
			'absolute top-3 z-[1] flex size-10 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-secondary hover:bg-surface-4 hover:text-contrast disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-secondary [&>svg]:size-5'
		const headerFieldClass =
			'h-10 cursor-pointer rounded-xl border-0 bg-surface-4 px-3 text-base font-semibold text-contrast outline-none hover:bg-surface-5 focus-visible:ring-4 focus-visible:ring-brand-shadow disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-surface-4'
		const timeFieldClass =
			'h-full !min-h-0 min-w-0 flex-1 rounded-xl border-0 bg-surface-4 px-2 text-center text-base font-semibold text-primary outline-none hover:bg-surface-5 focus:bg-surface-5'
		const clamped = (text: string, low: number, high: number) => {
			const typed = Number.parseInt(text, 10)
			return Number.isNaN(typed) ? null : Math.min(high, Math.max(low, typed))
		}
		return h.div.class('w-max select-none p-3 text-primary').children(
			Calendar(h, {
				key: 'calendar',
				props: {
					value,
					month: model.month,
					today: DateTime.nowUnsafe(),
					min,
					max,
					locale: intl.locale,
				},
				onEmit: {
					Picked: ({ date }) => Message.PickedDay({ date }),
					RequestedMonth: ({ month }) => Message.RequestedMonth({ month }),
				},
				view: (calendar) => {
					const [month] = calendar.months
					return calendar.root(h.div.class('relative w-[308px] outline-none')).children(
						calendar
							.previous(
								h.button
									.class(arrowClass, '!top-0 left-0')
									.attr('aria-label', t(messages.previousMonth)),
							)
							.children(ChevronLeftIcon(h).attr('aria-hidden', 'true')),
						calendar
							.next(
								h.button
									.class(arrowClass, '!top-0 right-0')
									.attr('aria-label', t(messages.nextMonth)),
							)
							.children(ChevronRightIcon(h).attr('aria-hidden', 'true')),
						month.heading(h.span.class('sr-only')).children(month.title),
						h.div.class('mb-1 flex h-10 items-center justify-center gap-2').children(
							h.select
								.class(headerFieldClass, 'min-w-28')
								.attr('aria-label', t(messages.month))
								.disabled(months.length < 2)
								.value(String(shown % 12))
								.on('change', (event) =>
									Message.RequestedMonth({ month: monthAt(year * 12 + Number(event.value)) }),
								)
								.children(
									months.map((each) =>
										h.option
											.key(String(each))
											.attr('value', String(each))
											.children(
												formatDateTime(intl, Date.UTC(2000, each, 1), {
													month: 'long',
													timeZone: 'UTC',
												}),
											),
									),
								),
							h.input
								.attrs({
									type: 'number',
									min: String(minYear),
									max: String(maxYear),
									'aria-label': t(messages.year),
								})
								.class(headerFieldClass, '!min-h-0 w-[84px] text-center')
								.disabled(minYear === maxYear)
								.value(String(year))
								.on('change', (event) => {
									const typed = clamped(event.value, minYear, maxYear)
									return typed === null
										? undefined
										: Message.RequestedMonth({ month: monthAt(typed * 12 + (shown % 12)) })
								}),
						),
						month
							.grid(h.table.class('w-full table-fixed border-separate border-spacing-0'))
							.children(
								h.thead.children(
									h.tr.children(
										calendar.weekdays.map((day, index) =>
											calendar
												.weekday({ element: h.th.key(day.long), index })
												.class('h-7 p-0 text-xs font-semibold text-secondary')
												.children(day.short),
										),
									),
								),
								h.tbody.children(
									month.weeks.map((week, index) =>
										h.tr.key(String(index)).children(
											week.map((date) => {
												const id = String(DateTime.toEpochMillis(date))
												return month
													.cell({ element: h.td.key(id).class('p-0'), date })
													.children(
														month
															.day({ element: h.button, date })
															.class(
																'flex aspect-square w-full cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-sm font-semibold text-primary outline-none enabled:hover:bg-surface-4 enabled:hover:text-contrast focus-visible:bg-surface-4 focus-visible:text-contrast disabled:cursor-not-allowed disabled:text-secondary disabled:opacity-40 data-[outside-month]:text-secondary data-[outside-month]:opacity-40 data-[selected]:!bg-brand data-[selected]:!text-brand-inverted',
															)
															.children(calendar.dayNumber(date)),
													)
											}),
										),
									),
								),
							),
					)
				},
			}),
			h.div
				.class(
					'mt-2 flex h-11 items-center gap-2 border-0 border-t border-solid border-surface-5 px-1 pt-2 leading-none',
				)
				.children(
					h.input
						.attrs({ type: 'number', min: '1', max: '12', 'aria-label': t(messages.hour) })
						.class(timeFieldClass)
						.value(String(hour % 12 === 0 ? 12 : hour % 12))
						.on('change', (event) => {
							const typed = clamped(event.value, 1, 12)
							return typed === null
								? undefined
								: Message.ChangedTime({ hour: (typed % 12) + (hour < 12 ? 0 : 12), minute })
						}),
					h.span.class('text-secondary').attr('aria-hidden', 'true').children(':'),
					h.input
						.attrs({ type: 'number', min: '0', max: '59', 'aria-label': t(messages.minute) })
						.class(timeFieldClass)
						.value(String(minute).padStart(2, '0'))
						.on('change', (event) => {
							const typed = clamped(event.value, 0, 59)
							return typed === null ? undefined : Message.ChangedTime({ hour, minute: typed })
						}),
					h.button
						.attrs({ type: 'button', 'aria-label': t(messages.halfOfDay) })
						.class(
							'flex h-full w-14 cursor-pointer items-center justify-center rounded-xl border-0 bg-surface-4 px-3 text-base font-semibold text-primary hover:bg-surface-5 focus-visible:bg-surface-5',
						)
						.on('click', Message.ChangedTime({ hour: (hour + 12) % 24, minute }))
						.children(hour < 12 ? 'AM' : 'PM'),
				),
		)
	},
})
