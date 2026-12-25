import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Calendar } from 'effect/ui/kit'

import { defineMessages } from '../../../composables/i18n.ts'
import { I18n } from '../../../providers/i18n.ts'
import { calendarArrow, calendarHeader, CalendarNumber, monthAt, monthIndex } from './DatePicker.ts'

const messages = defineMessages({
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

const within = (
	{ min, max }: { readonly min: number; readonly max: number },
	value: DateTime.DateTime,
) =>
	DateTimePickerEvents.Changed({
		value: Math.min(max, Math.max(min, DateTime.toEpochMillis(value))),
	})

/** Flatpickr always shows six weeks. */
const sixWeeks = (weeks: ReadonlyArray<ReadonlyArray<DateTime.Utc>>) => {
	const [[first] = []] = weeks
	return first === undefined
		? []
		: Array.from({ length: 6 }, (_, week) =>
				Array.from({ length: 7 }, (_, day) => DateTime.add(first, { days: week * 7 + day })),
			)
}

/**
 * Modrinth's `DatePicker` with `enable-time` and `calendar-only`: one month to pick a day in, with
 * the time under it. What is picked stays between `min` and `max`. The owner keeps `value`.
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
			return $.evolve({ month: monthAt(monthIndex(date)) }).emit(within($.props, value))
		},
		RequestedMonth: ($, { month }) => $.evolve({ month }),
		ChangedTime: ($, { hour, minute }) =>
			$.emit(within($.props, DateTime.setParts(local($.props.value), { hour, minute }))),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage
		const value = local(h.props.value)
		const min = local(h.props.min)
		const max = local(h.props.max)
		const { hour, minute } = DateTime.toParts(value)
		const shown = monthIndex(model.month)
		const timeField = (
			key: string,
			label: string,
			number: number,
			onTyped: (text: string) => typeof Message.Type,
			onStepped: (by: -1 | 1) => typeof Message.Type,
		) =>
			CalendarNumber(h, {
				key,
				props: {
					value: String(number).padStart(2, '0'),
					label,
					digits: 2,
					selects: true,
					class: 'h-full min-w-0 flex-1 rounded-xl bg-surface-4',
					inputClass: 'bg-transparent text-sm text-primary hover:bg-surface-5 focus:bg-surface-5',
				},
				onEmit: { Typed: ({ text }) => onTyped(text), Stepped: ({ by }) => onStepped(by) },
			})
		return h.div.class('relative top-0.5 w-max select-none p-3 text-primary').children(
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
							.previous(calendarArrow(h, intl, 'previous').class('-top-0.5 left-0.5'))
							.children(ChevronLeftIcon(h).attr('aria-hidden', 'true')),
						calendar
							.next(calendarArrow(h, intl, 'next').class('-top-0.5 right-0.5'))
							.children(ChevronRightIcon(h).attr('aria-hidden', 'true')),
						month.heading(h.span.class('sr-only')).children(month.title),
						calendarHeader(h, {
							key: 'year',
							intl,
							index: shown,
							first: monthIndex(min),
							last: monthIndex(max),
							onMonth: (picked) => Message.RequestedMonth({ month: monthAt(picked) }),
						}),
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
									sixWeeks(month.weeks).map((week, index) =>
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
					'mt-2 flex h-11 w-[308px] items-center gap-2 border-0 border-t border-solid border-surface-5 px-1 pt-2 leading-none',
				)
				.children(
					timeField(
						'hour',
						t(messages.hour),
						hour % 12 === 0 ? 12 : hour % 12,
						(text) => {
							const typed = text.length === 1 ? Math.max(1, Number(text)) : Number(text)
							return Message.ChangedTime({ hour: (typed % 12) + (hour < 12 ? 0 : 12), minute })
						},
						(by) => Message.ChangedTime({ hour: (hour + by + 24) % 24, minute }),
					),
					h.span
						.class('text-sm font-bold text-secondary')
						.attr('aria-hidden', 'true')
						.children(':'),
					timeField(
						'minute',
						t(messages.minute),
						minute,
						(text) => Message.ChangedTime({ hour, minute: Number(text) % 60 }),
						(by) => {
							const next = minute + by * 5
							return next > 59
								? Message.ChangedTime({ hour: (hour + 1) % 24, minute: 0 })
								: next < 0
									? Message.ChangedTime({ hour: (hour + 23) % 24, minute: next + 60 })
									: Message.ChangedTime({ hour, minute: next })
						},
					),
					h.button
						.attrs({ type: 'button', 'aria-label': t(messages.halfOfDay) })
						.class(
							'flex h-full w-14 cursor-pointer items-center justify-center rounded-xl border-0 bg-surface-4 px-3 text-sm font-semibold text-primary hover:bg-surface-5 focus-visible:bg-surface-5',
						)
						.on('click', Message.ChangedTime({ hour: (hour + 12) % 24, minute }))
						.children(hour < 12 ? 'AM' : 'PM'),
				),
		)
	},
})
