import { IntlFormatted } from '../../../../components/base/IntlFormatted.ts'
import { SearchableCombobox } from '../../../../components/base/SearchableCombobox.ts'
import { defineMessages, LOCALES, type VIntl } from '../../../../composables/i18n.ts'
import {
	commonSettingsMessages,
	languageSelectorMessages,
} from '../../../../utils/common-messages.ts'
import type { Html } from 'effect/ui/html'

import type { LanguageProduct } from './language-settings-coverage.ts'
import { languageCoverage } from './language-settings-coverage.generated.ts'

const messages = defineMessages({
	volunteers: {
		id: 'settings.language.volunteers',
		defaultMessage: 'Translated by volunteers on <crowdin-link>Crowdin</crowdin-link>.',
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

/** Who translates the product, with a link to help. */
export const languageCredit = <M>(h: Html.H<M>, intl: VIntl) =>
	IntlFormatted(h, {
		intl,
		messageId: messages.volunteers,
		tags: {
			'crowdin-link': (chunks) =>
				h.a
					.attrs({ href: 'https://translate.modrinth.com', target: '_blank', rel: 'noopener' })
					.class('text-link hover:underline')
					.children(chunks),
		},
	})

/**
 * A dropdown of every language, with its flag and how much of the product it covers, best covered
 * first. Typing searches by either name.
 */
export const LanguageSelect = <M>(
	h: Html.H<M>,
	{
		intl,
		product,
		locale,
		onPick,
	}: {
		readonly intl: VIntl
		readonly product: LanguageProduct
		readonly locale: string
		readonly onPick: (locale: string) => M
	},
) => {
	const coverage: Readonly<Record<string, { readonly percentage: number }>> =
		languageCoverage[product]
	const coverageTip =
		product === 'app' ? messages.appCoverageTooltip : messages.websiteCoverageTooltip
	const covered = (code: string) => coverage[code]?.percentage
	return SearchableCombobox(h, {
		key: 'language',
		props: {
			value: locale,
			label: intl.formatMessage(commonSettingsMessages.language),
			placeholder: intl.formatMessage(languageSelectorMessages.searchFieldPlaceholder),
			emptyLabel: intl.formatMessage(languageSelectorMessages.noResults),
			options: LOCALES.toSorted((a, b) => (covered(b.code) ?? -1) - (covered(a.code) ?? -1)).map(
				({ code, name, translatedName }) => {
					const meta = metas[code]
					const label = meta?.displayName?.message ?? name
					const translated = intl.formatMessage(translatedName)
					const words = meta?.searchTerms?.message
					const percentage = covered(code)
					const image = flagUrl(code)
					return {
						value: code,
						label,
						keywords: [code, ...(words === undefined || words === '-' ? [] : words.split('\n'))],
						...(translated.localeCompare(label, undefined, { sensitivity: 'base' }) !== 0 && {
							detail: translated,
						}),
						...(image !== undefined && { image }),
						...(percentage !== undefined && {
							trailing: {
								text: `${percentage}%`,
								tooltip: intl.formatMessage(coverageTip, { percentage }),
							},
						}),
					}
				},
			),
		},
		onEmit: { Selected: ({ value }) => onPick(value), FooterClicked: () => undefined },
	})
}
