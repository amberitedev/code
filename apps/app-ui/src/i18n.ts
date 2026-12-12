import englishApp from '../../app-frontend/src/locales/en-US/index.json'
import englishUi from '../../../packages/ui/src/locales/en-US/index.json'
import {
	buildLocaleMessages,
	type CrowdinMessages,
	FALLBACK_LOCALE,
	LOCALES,
	makeVIntl,
} from '@amberite/effect-ui/composables/i18n'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { HttpClient } from 'effect/http'
import { Command } from 'effect/ui'

// The catalogs stay where Crowdin syncs them until the Vue App is gone.
const localeUrls = import.meta.glob<string>('../../app-frontend/src/locales/*/index.json', {
	eager: true,
	query: '?url',
	import: 'default',
})
const uiLocaleUrls = import.meta.glob<string>('../../../packages/ui/src/locales/*/index.json', {
	eager: true,
	query: '?url',
	import: 'default',
})

const english = buildLocaleMessages({
	'./app/en-US/index.json': { default: englishApp },
	'./ui/en-US/index.json': { default: englishUi },
})

/** English, which every App starts in and falls back to. */
export const englishIntl = makeVIntl(FALLBACK_LOCALE, english)

class TranslationsUnavailable extends Schema.TaggedError<TranslationsUnavailable>()(
	'TranslationsUnavailable',
	{ url: Schema.optional(Schema.String), status: Schema.optional(Schema.Number) },
) {}

const fetchMessages = Effect.fn('fetchMessages')(function* (url: string | undefined) {
	if (!url) return yield* new TranslationsUnavailable({})
	const response = yield* HttpClient.get(url)
	if (response.status >= 400) {
		return yield* new TranslationsUnavailable({ url, status: response.status })
	}
	return (yield* response.json) as CrowdinMessages
})

const loadLocale = Effect.fn('LoadLocale')(function* (requested: string) {
	const locale = LOCALES.some(({ code }) => code === requested) ? requested : FALLBACK_LOCALE
	if (locale === FALLBACK_LOCALE) return englishIntl
	const [app, ui] = yield* Effect.all([
		fetchMessages(localeUrls[`../../app-frontend/src/locales/${locale}/index.json`]),
		fetchMessages(uiLocaleUrls[`../../../packages/ui/src/locales/${locale}/index.json`]),
	])
	return makeVIntl(locale, {
		...english,
		...buildLocaleMessages({
			[`./app/${locale}/index.json`]: { default: app },
			[`./ui/${locale}/index.json`]: { default: ui },
		}),
	})
})

/**
 * Loads a language's catalog, as the old `setLocale` did before switching. The latest load wins.
 * A caller switches by writing the result: `$.run(I18n.set(intl))`. A catalog that fails to load
 * gives `undefined`, and the language stays as it was.
 * @public
 */
export class LoadLocale extends Command.Service<LoadLocale>()('i18n/LoadLocale', {
	args: { locale: Schema.String },
	mode: 'switch',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			HttpClient.HttpClient,
			(http) =>
				({ locale }) =>
					loadLocale(locale).pipe(
						Effect.provideService(HttpClient.HttpClient, http),
						Effect.tapError((cause) => Effect.logError('Could not load translations', cause)),
						Effect.orElseSucceed(() => undefined),
					),
		),
	)
}
