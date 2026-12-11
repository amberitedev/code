import { Effect, Schema } from 'effect'
import { Html } from 'effect/ui/html'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { expect, it } from 'vite-plus/test'

import { IntlFormatted } from '../components/base/IntlFormatted.ts'
import { I18n } from '../providers/i18n.ts'
import { makeVIntl, type MessageDescriptor, type MessageValues } from './i18n.ts'

const messages = {
	'en-US': {
		'app.title': 'Amberite',
		'mods.count': '{count, plural, one {# mod} other {# mods}}',
		greeting: 'Hello {name}',
		'only.english': 'Only in {lang}',
		size: '{n, number} bytes',
		rich: 'Read <b>this</b>',
		quote: "Don''t touch '{name}'",
		select: '{type, select, mod {Mod} other {Project}}',
	},
	'de-DE': {
		'mods.count': '{count, plural, one {# Mod} other {# Mods}}',
		size: '{n, number} Bytes',
	},
}

// Each expected string is what the old App's vue-i18n, its ICU message compiler and `useVIntl`'s
// default-message fallback returned for the same messages and values.
const cases: ReadonlyArray<[string, MessageDescriptor, MessageValues, string]> = [
	['en-US', { id: 'app.title', defaultMessage: 'Modrinth' }, {}, 'Amberite'],
	['en-US', { id: 'missing', defaultMessage: 'Fallback {x}' }, { x: 'here' }, 'Fallback here'],
	['en-US', { id: 'missing.no.default' }, {}, 'missing.no.default'],
	['en-US', { id: 'mods.count' }, { count: 1 }, '1 mod'],
	['en-US', { id: 'mods.count' }, { count: 1500 }, '1,500 mods'],
	['en-US', { id: 'greeting' }, {}, 'Hello {name}'],
	['en-US', { id: 'size' }, { n: 1234567.89 }, '1,234,567.89 bytes'],
	['en-US', { id: 'rich' }, {}, 'Read <b>this</b>'],
	['en-US', { id: 'quote' }, { name: 'x' }, "Don't touch {name}"],
	['en-US', { id: 'select' }, { type: 'mod' }, 'Mod'],
	['de-DE', { id: 'size' }, { n: 1234.5 }, '1.234,5 Bytes'],
	['de-DE', { id: 'only.english' }, { lang: 'English' }, 'Only in English'],
	['de-DE', { id: 'missing', defaultMessage: '{n, number}' }, { n: 1234.5 }, '1.234,5'],
	['en-US', { id: 'bad', defaultMessage: 'Broken {' }, {}, 'Broken {'],
	['de-DE', { id: 'mods.count' }, { count: 2 }, '2 Mods'],
]

it('formats messages as the old App did', () => {
	for (const [locale, descriptor, values, expected] of cases) {
		expect(makeVIntl(locale, messages).formatMessage(descriptor, values)).toBe(expected)
	}
})

const Notice = Html.component({
	name: 'Notice',
	model: Schema.Null,
	message: Schema.Never,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: ($) => $.model,
	view: (h) =>
		h.p(
			IntlFormatted(h, {
				intl: h.reads.intl,
				messageId: { id: 'notice', defaultMessage: 'Read <b>this</b> now, {name}' },
				values: { name: 'Ada' },
				tags: { b: (chunks) => h.strong.children(chunks) },
			}),
		),
})

it('draws the tags of a message with the caller’s markup', () =>
	Effect.runPromise(
		Effect.scoped(
			Effect.gen(function* () {
				const scene = yield* HtmlScene.make(Notice, {})
				scene
					.shared(I18n, makeVIntl('en-US', {}))
					.expect(Locator.inside(HtmlLocator.role('paragraph'), HtmlLocator.role('strong')))
					.toHaveText('this')
					.expect(HtmlLocator.role('paragraph'))
					.toHaveText('Read this now, Ada')
			}),
		),
	))

const Quoted = Html.component({
	name: 'Quoted',
	model: Schema.Null,
	message: Schema.Never,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: ($) => $.model,
	view: (h) =>
		h.p(
			IntlFormatted(h, {
				intl: h.reads.intl,
				messageId: { id: 'rich.quoted' },
				values: { n: 1234.5 },
				tags: { b: (chunks) => h.strong.children(chunks) },
			}),
		),
})

it('formats a tagged message once, in the locale it was found in', () =>
	Effect.runPromise(
		Effect.scoped(
			Effect.gen(function* () {
				const scene = yield* HtmlScene.make(Quoted, {})
				scene
					.shared(
						I18n,
						makeVIntl('de-DE', { 'en-US': { 'rich.quoted': "Don''t <b>touch</b> {n, number}" } }),
					)
					.expect(HtmlLocator.role('paragraph'))
					.toHaveText("Don't touch 1,234.5")
			}),
		),
	))
