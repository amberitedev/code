import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import * as Effect from 'effect/Effect'
import { Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Admonition } from '../../../../components/base/Admonition.ts'
import { CheckCircleButton } from '../../../../components/base/buttons/CheckCircleButton.ts'
import { Input } from '../../../../components/base/inputs/Input.ts'
import { IntlFormatted } from '../../../../components/base/IntlFormatted.ts'
import { ScrollFade } from '../../../../components/base/ScrollFade.ts'
import { HoverTip } from '../../../../components/floating/HoverTip.ts'
import { defineMessages, LOCALES, type VIntl } from '../../../../composables/i18n.ts'
import { languageSelectorMessages } from '../../../../utils/common-messages.ts'
import type { LanguageProduct } from './language-settings-coverage.ts'
import { languageCoverage } from './language-settings-coverage.generated.ts'

/** Enter in the search field moves to the first language listed. */
export const EnterFocusesFirst = Mount.make('LanguageEnterFocusesFirst', {}, (list: HTMLElement) =>
	Effect.acquireUseRelease(
		Effect.sync(() => {
			const onKeydown = (event: KeyboardEvent) => {
				if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return
				list.querySelector<HTMLElement>('[role="radio"]')?.focus()
			}
			list.addEventListener('keydown', onKeydown)
			return () => list.removeEventListener('keydown', onKeydown)
		}),
		() => Effect.never,
		(stop) => Effect.sync(stop),
	),
)

const messages = defineMessages({
	coverageLabel: {
		id: 'settings.language.coverage.label',
		defaultMessage: '{percentage}% supported',
	},
	appCoverageTooltip: {
		id: 'settings.language.coverage.app-tooltip',
		defaultMessage: 'About {percentage}% of Modrinth is available in this language.',
	},
	websiteCoverageTooltip: {
		id: 'settings.language.coverage.website-tooltip',
		defaultMessage: 'About {percentage}% of the website is available in this language.',
	},
})

interface MetaMessage {
	readonly message: string
}

// Crowdin's per-locale names, such as "Deutsch (Schweiz)", and extra search words.
const metas = Object.fromEntries(
	Object.entries(
		import.meta.glob<{
			default: { displayName?: MetaMessage; searchTerms?: MetaMessage }
		}>('../../../../locales/*/meta.json', { eager: true }),
	).map(([path, module]) => [path.split('/').at(-2) ?? '', module.default]),
)

// Locales whose code ends in no country use another flag.
const FLAG_REGIONS: Readonly<Record<string, string>> = { 'es-419': 'mx', 'sr-CS': 'rs' }

const flagUrl = (code: string) => {
	const region = FLAG_REGIONS[code] ?? code.split('-').at(-1)
	return region !== undefined && /^[a-z]{2}$/i.test(region)
		? `https://flagcdn.com/${region.toLowerCase()}.svg`
		: undefined
}

/**
 * Modrinth's language settings: a warning, a search, and each language with its flag and how much
 * of the product it covers, best covered first. The list scrolls by itself, so it fits in a card of
 * a longer page. The owner keeps the search text.
 */
export const LanguageSettings = <M>(
	h: Html.H<M>,
	{
		intl,
		product,
		locale,
		query,
		onQuery,
		onPick,
	}: {
		readonly intl: VIntl
		readonly product: LanguageProduct
		readonly locale: string
		readonly query: string
		readonly onQuery: (query: string) => M
		readonly onPick: (locale: string) => M
	},
) => {
	const platform = intl.formatMessage(
		product === 'app'
			? languageSelectorMessages.platformApp
			: languageSelectorMessages.platformSite,
	)
	const coverage: Readonly<Record<string, { readonly percentage: number }>> =
		languageCoverage[product]
	const locales = LOCALES.map((definition) => {
		const meta = metas[definition.code]
		return {
			code: definition.code,
			displayName: meta?.displayName?.message ?? definition.name,
			translatedName: intl.formatMessage(definition.translatedName),
			searchTerms:
				meta?.searchTerms?.message === '-' ? [] : (meta?.searchTerms?.message.split('\n') ?? []),
			coverage: coverage[definition.code]?.percentage,
		}
	}).toSorted((a, b) => (b.coverage ?? -1) - (a.coverage ?? -1))
	const needle = query.trim().toLowerCase()
	const searching = needle !== ''
	const shown = searching
		? locales.filter((entry) =>
				[entry.code, entry.displayName, entry.translatedName, ...entry.searchTerms].some((text) =>
					text.toLowerCase().includes(needle),
				),
			)
		: locales
	const category = intl.formatMessage(
		searching ? languageSelectorMessages.searchResults : languageSelectorMessages.standardLanguages,
	)
	const coverageTip =
		product === 'app' ? messages.appCoverageTooltip : messages.websiteCoverageTooltip
	return h.div.children(
		Admonition(h, {
			type: 'warning',
			body: intl.formatMessage(languageSelectorMessages.languageWarning, { platform }),
		}).class('mb-4 shadow-none'),
		h.p.class('m-0 mb-4 text-secondary').children(
			IntlFormatted(h, {
				intl,
				messageId: languageSelectorMessages.languagesDescription,
				values: { platform },
				tags: {
					'crowdin-link': (chunks) =>
						h.a
							.attrs({ href: 'https://translate.modrinth.com', target: '_blank', rel: 'noopener' })
							.class('text-link hover:underline')
							.children(chunks),
				},
			}),
		),
		h.div
			.class('flex flex-col gap-4')
			.onMount(EnterFocusesFirst())
			.children(
				LOCALES.length > 1 &&
					h.div.children(
						Input(h, {
							id: 'language-search',
							type: 'search',
							name: 'language',
							icon: SearchIcon,
							value: query,
							placeholder: intl.formatMessage(languageSelectorMessages.searchFieldPlaceholder),
							wrapperClass: 'w-full',
							onInput: (value) => onQuery(String(value ?? '')),
						}),
						h.div
							.class('sr-only')
							.attr('aria-live', 'polite')
							.children(
								searching
									? intl.formatMessage(languageSelectorMessages.searchResultsAnnouncement, {
											matches: shown.length,
										})
									: '',
							),
					),
				ScrollFade(h, {
					maxHeight: '20rem',
					content: h.div
						.attrs({ role: 'radiogroup', 'aria-label': category })
						// The scroll area grows to fit its content; no width of its own lets long names truncate.
						.class('flex w-0 min-w-full flex-col gap-1')
						.children(
							h.strong.class('pb-1 font-semibold text-contrast').children(category),
							searching &&
								shown.length === 0 &&
								h.div
									.class('p-4 text-secondary')
									.attr('tabindex', '0')
									.children(intl.formatMessage(languageSelectorMessages.noResults)),
							shown.map((entry) => {
								const flag = flagUrl(entry.code)
								const translated =
									entry.translatedName.localeCompare(entry.displayName, undefined, {
										sensitivity: 'base',
									}) !== 0
								const label = [
									entry.displayName,
									translated && entry.translatedName,
									entry.coverage !== undefined &&
										intl.formatMessage(messages.coverageLabel, { percentage: entry.coverage }),
								]
									.filter((part) => part !== false)
									.join('. ')
								return CheckCircleButton(h, {
									checked: entry.code === locale,
									children: [
										flag !== undefined &&
											h.img
												.attrs({ src: flag, alt: '', 'aria-hidden': 'true', loading: 'lazy' })
												.class('h-4 w-6 shrink-0 rounded-sm object-cover'),
										h.span
											.class('flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden')
											.children(
												h.span.class('truncate text-sm sm:text-base').children(entry.displayName),
												translated &&
													h.span
														.class('truncate text-xs font-normal text-secondary sm:text-sm')
														.children(entry.translatedName),
											),
										entry.coverage !== undefined &&
											HoverTip(h, {
												delay: 0,
												key: `coverage-${entry.code}`,
												text: intl.formatMessage(coverageTip, { percentage: entry.coverage }),
												labelled: false,
												class: 'ml-auto shrink-0 text-xs font-normal text-secondary sm:text-sm',
												trigger: h.span.children(`${entry.coverage}%`),
											}),
									],
								})
									.key(entry.code)
									.attr('aria-label', label)
									.on('click', onPick(entry.code))
							}),
						),
				}),
			),
	)
}
