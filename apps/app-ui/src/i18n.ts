import englishApp from '../../app-frontend/src/locales/en-US/index.json'
import englishUi from '../../../packages/ui/src/locales/en-US/index.json'
import {
	buildLocaleMessages,
	type CrowdinMessages,
	FALLBACK_LOCALE,
	LOCALES,
	makeVIntl,
} from '@amberite/effect-ui/composables/i18n'
import { Effect, Schema } from 'effect'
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

const fetchMessages = (url: string | undefined) =>
	Effect.tryPromise(async (): Promise<CrowdinMessages> => {
		if (!url) throw new Error('No translations for this locale')
		const response = await fetch(url)
		if (!response.ok) throw new Error(`Could not load translations: ${response.status}`)
		return response.json()
	})

/**
 * Loads a language's catalog, as the old `setLocale` did before switching. The latest load wins.
 * A caller switches by writing the result: `$.run(I18n.set(intl))`. A catalog that fails to load
 * gives `undefined`, and the language stays as it was.
 * @public
 */
export const LoadLocale = Command.make(
	'LoadLocale',
	{ args: { locale: Schema.String }, mode: 'switch' },
	({ locale: requested }) => {
		const locale = LOCALES.some(({ code }) => code === requested) ? requested : FALLBACK_LOCALE
		if (locale === FALLBACK_LOCALE) return Effect.succeed(englishIntl)
		return Effect.all([
			fetchMessages(localeUrls[`../../app-frontend/src/locales/${locale}/index.json`]),
			fetchMessages(uiLocaleUrls[`../../../packages/ui/src/locales/${locale}/index.json`]),
		]).pipe(
			Effect.map(([app, ui]) =>
				makeVIntl(locale, {
					...english,
					...buildLocaleMessages({
						[`./app/${locale}/index.json`]: { default: app },
						[`./ui/${locale}/index.json`]: { default: ui },
					}),
				}),
			),
			Effect.tapError((cause) => Effect.logError('Could not load translations', cause)),
			Effect.orElseSucceed(() => undefined),
		)
	},
)
