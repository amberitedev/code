import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Calendar } from 'effect/ui/kit'

import { FALLBACK_LOCALE, makeVIntl } from '../../../composables/i18n.ts'
import { I18n } from '../../../providers/i18n.ts'
import { CalendarNumber, DatePicker } from './DatePicker.ts'
import { DateTimePicker } from './DateTimePicker.ts'

const intl = makeVIntl(FALLBACK_LOCALE, {})
const december = (day: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, day))

const day = (day: number) =>
	HtmlLocator.role('button', { name: new RegExp(`December ${day}, 2026`) })

it.effect('an end of a whole range moves to the next day clicked', () =>
	Effect.map(
		HtmlScene.make(DatePicker, { start: december(8), end: december(10), today: december(24) }),
		(scene) =>
			scene
				.shared(I18n, intl)
				.childEmit(Calendar, { _tag: 'Picked', date: december(8) })
				.childEmit(Calendar, { _tag: 'Picked', date: december(14) })
				.emitted({ _tag: 'Changed', start: december(10), end: december(14) }),
	),
)

it.effect('an end of a whole range follows a drag', () =>
	Effect.map(
		HtmlScene.make(DatePicker, { start: december(8), end: december(10), today: december(24) }),
		(scene) =>
			scene
				.shared(I18n, intl)
				.fire(day(10), 'pointerdown', { button: 0 })
				.fire(day(6), 'pointerenter')
				.emitted({ _tag: 'Changed', start: december(6), end: december(8) }),
	),
)

const at = (hour: number, minute: number) => new Date(2026, 11, 10, hour, minute).getTime()

it.effect('a typed hour keeps its half of the day and stays in bounds', () =>
	Effect.map(
		HtmlScene.make(DateTimePicker, { value: at(15, 30), min: at(14, 0), max: at(20, 0) }),
		(scene) =>
			scene
				.shared(I18n, intl)
				.childEmit(CalendarNumber, 'hour', { _tag: 'Typed', text: '04' })
				.emitted({ _tag: 'Changed', value: at(16, 30) })
				.childEmit(CalendarNumber, 'hour', { _tag: 'Typed', text: '11' })
				.emitted({ _tag: 'Changed', value: at(20, 0) }),
	),
)

it.effect('a number shows what is typed until its field is left', () =>
	Effect.map(HtmlScene.make(CalendarNumber, { value: '09', label: 'Hour', digits: 2 }), (scene) => {
		const field = HtmlLocator.role('textbox', { name: 'Hour' })
		return scene
			.type(field, '1x')
			.emitted({ _tag: 'Typed', text: '1' })
			.expect(field)
			.toHaveValue('1')
			.blur(field)
			.expect(field)
			.toHaveValue('09')
	}),
)
