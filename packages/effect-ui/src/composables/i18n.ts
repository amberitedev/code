// The App's translations: the same message ids, Crowdin files and ICU formatting as the old
// `useVIntl()` (`packages/ui/src/composables/i18n.ts`), without vue-i18n. Views read the current
// formatter through the `I18n` shared key (`providers/i18n.ts`).

import IntlMessageFormat, { type FormatXMLElementFn, type PrimitiveType } from 'intl-messageformat'

import { i18nDebugAtom, type I18nDebugContext } from './i18n-debug.ts'

export interface MessageDescriptor {
	readonly id: string
	readonly defaultMessage?: string
	readonly description?: string
}

export type MessageDescriptorMap<K extends string> = Record<K, MessageDescriptor>

export type CrowdinMessages = Record<string, { message?: string; defaultMessage?: string } | string>

export function defineMessage<const T extends MessageDescriptor>(descriptor: T): T {
	return descriptor
}

export function defineMessages<K extends string, const T extends MessageDescriptorMap<K>>(
	descriptors: T,
): T {
	return descriptors
}

export interface LocaleDefinition {
	code: string
	name: string
	translatedName: MessageDescriptor
	numeric?: Intl.RelativeTimeFormatNumeric
	compactNumberPlural?: number
	dir?: 'ltr' | 'rtl'
	serverLanguageCode?: string
}

export const LOCALES: LocaleDefinition[] = [
	// Commented out as it's RTL - will enable when we have better RTL support
	// {
	// 	code: 'ar-SA',
	// 	name: 'العربية (السعودية)',
	// 	translatedName: defineMessage({ id: 'locale.ar-SA', defaultMessage: 'Arabic' }),
	// 	dir: 'rtl',
	// },
	{
		code: 'cs-CZ',
		name: 'Čeština',
		translatedName: defineMessage({ id: 'locale.cs-CZ', defaultMessage: 'Czech' }),
	},
	{
		code: 'da-DK',
		name: 'Dansk',
		translatedName: defineMessage({ id: 'locale.da-DK', defaultMessage: 'Danish' }),
	},
	{
		code: 'de-CH',
		name: 'Deutsch (Schweiz)',
		translatedName: defineMessage({ id: 'locale.de-CH', defaultMessage: 'German (Switzerland)' }),
	},
	{
		code: 'de-DE',
		name: 'Deutsch (Deutschland)',
		translatedName: defineMessage({ id: 'locale.de-DE', defaultMessage: 'German (Germany)' }),
	},
	{
		code: 'en-US',
		name: 'English (United States)',
		translatedName: defineMessage({
			id: 'locale.en-US',
			defaultMessage: 'English (United States)',
		}),
	},
	{
		code: 'es-419',
		name: 'Español (Latinoamérica)',
		translatedName: defineMessage({
			id: 'locale.es-419',
			defaultMessage: 'Spanish (Latin America)',
		}),
	},
	{
		code: 'es-ES',
		name: 'Español (España)',
		translatedName: defineMessage({ id: 'locale.es-ES', defaultMessage: 'Spanish (Spain)' }),
	},
	{
		code: 'fi-FI',
		name: 'Suomi',
		translatedName: defineMessage({ id: 'locale.fi-FI', defaultMessage: 'Finnish' }),
	},
	{
		code: 'fil-PH',
		name: 'Filipino',
		translatedName: defineMessage({ id: 'locale.fil-PH', defaultMessage: 'Filipino' }),
		compactNumberPlural: 1,
		serverLanguageCode: 'tl',
	},
	{
		code: 'fr-FR',
		name: 'Français',
		translatedName: defineMessage({ id: 'locale.fr-FR', defaultMessage: 'French' }),
	},
	{
		code: 'he-IL',
		name: 'עברית',
		translatedName: defineMessage({ id: 'locale.he-IL', defaultMessage: 'Hebrew' }),
		dir: 'rtl',
	},
	{
		code: 'hu-HU',
		name: 'Magyar',
		translatedName: defineMessage({ id: 'locale.hu-HU', defaultMessage: 'Hungarian' }),
	},
	{
		code: 'id-ID',
		name: 'Bahasa Indonesia',
		translatedName: defineMessage({ id: 'locale.id-ID', defaultMessage: 'Indonesian' }),
	},
	{
		code: 'it-IT',
		name: 'Italiano (Italia)',
		translatedName: defineMessage({ id: 'locale.it-IT', defaultMessage: 'Italian (Italy)' }),
		numeric: 'always',
	},
	{
		code: 'ja-JP',
		name: '日本語',
		translatedName: defineMessage({ id: 'locale.ja-JP', defaultMessage: 'Japanese' }),
	},
	{
		code: 'ko-KR',
		name: '한국어',
		translatedName: defineMessage({ id: 'locale.ko-KR', defaultMessage: 'Korean' }),
	},
	{
		code: 'ms-MY',
		name: 'Bahasa Melayu',
		translatedName: defineMessage({ id: 'locale.ms-MY', defaultMessage: 'Malay' }),
	},
	{
		code: 'nl-NL',
		name: 'Nederlands',
		translatedName: defineMessage({ id: 'locale.nl-NL', defaultMessage: 'Dutch' }),
	},
	{
		code: 'no-NO',
		name: 'Norsk (Bokmål)',
		translatedName: defineMessage({ id: 'locale.no-NO', defaultMessage: 'Norwegian Bokmål' }),
	},
	{
		code: 'pl-PL',
		name: 'Polski',
		translatedName: defineMessage({ id: 'locale.pl-PL', defaultMessage: 'Polish' }),
	},
	{
		code: 'pt-BR',
		name: 'Português (Brasil)',
		translatedName: defineMessage({ id: 'locale.pt-BR', defaultMessage: 'Portuguese (Brazil)' }),
	},
	{
		code: 'pt-PT',
		name: 'Português (Portugal)',
		translatedName: defineMessage({ id: 'locale.pt-PT', defaultMessage: 'Portuguese (Portugal)' }),
	},
	{
		code: 'ro-RO',
		name: 'Română',
		translatedName: defineMessage({ id: 'locale.ro-RO', defaultMessage: 'Romanian' }),
	},
	{
		code: 'ru-RU',
		name: 'Русский',
		translatedName: defineMessage({ id: 'locale.ru-RU', defaultMessage: 'Russian' }),
		numeric: 'always',
	},
	{
		code: 'sr-CS',
		name: 'Srpski (latinica)',
		translatedName: defineMessage({ id: 'locale.sr-CS', defaultMessage: 'Serbian (Latin)' }),
	},
	{
		code: 'sv-SE',
		name: 'Svenska',
		translatedName: defineMessage({ id: 'locale.sv-SE', defaultMessage: 'Swedish' }),
	},
	{
		code: 'th-TH',
		name: 'ไทย',
		translatedName: defineMessage({ id: 'locale.th-TH', defaultMessage: 'Thai' }),
	},
	{
		code: 'tr-TR',
		name: 'Türkçe',
		translatedName: defineMessage({ id: 'locale.tr-TR', defaultMessage: 'Turkish' }),
	},
	{
		code: 'uk-UA',
		name: 'Українська',
		translatedName: defineMessage({ id: 'locale.uk-UA', defaultMessage: 'Ukrainian' }),
	},
	{
		code: 'vi-VN',
		name: 'Tiếng Việt',
		translatedName: defineMessage({ id: 'locale.vi-VN', defaultMessage: 'Vietnamese' }),
	},
	{
		code: 'zh-CN',
		name: '简体中文',
		translatedName: defineMessage({ id: 'locale.zh-CN', defaultMessage: 'Chinese (Simplified)' }),
	},
	{
		code: 'zh-TW',
		name: '繁體中文',
		translatedName: defineMessage({ id: 'locale.zh-TW', defaultMessage: 'Chinese (Traditional)' }),
	},
]

export function transformCrowdinMessages(messages: CrowdinMessages): Record<string, string> {
	const result: Record<string, string> = {}
	for (const [key, value] of Object.entries(messages)) {
		const message = typeof value === 'string' ? value : (value.message ?? value.defaultMessage)
		if (message) result[key] = message
	}
	return result
}

const LOCALE_CODES = new Set(LOCALES.map((locale) => locale.code))

/**
 * Each listed locale's messages from Crowdin files keyed by a path ending in
 * `/<locale>/index.json` or `/<locale>/meta.json`, later files winning.
 * Usage: `buildLocaleMessages(import.meta.glob('./locales/* /index.json', { eager: true }))`.
 */
export function buildLocaleMessages(
	...allModules: ReadonlyArray<Record<string, { default: CrowdinMessages }>>
): Record<string, Record<string, string>> {
	const messages: Record<string, Record<string, string>> = {}
	for (const modules of allModules) {
		for (const [path, module] of Object.entries(modules)) {
			const locale = path.match(/\/([^/]+)\/(index|meta)\.json$/)?.[1]
			if (locale === undefined || !LOCALE_CODES.has(locale)) continue
			messages[locale] = Object.assign(
				messages[locale] ?? {},
				transformCrowdinMessages(module.default),
			)
		}
	}
	return messages
}

/** The locale a message missing from the current one is read from. */
export const FALLBACK_LOCALE = 'en-US'

export type MessageValues = Readonly<Record<string, PrimitiveType>>

/** Values for a message with tags: each tag's value renders its chunks. */
export type RichValues<T> = Readonly<Record<string, PrimitiveType | T | FormatXMLElementFn<T>>>

/** Each loaded locale's messages, by message id. */
export type LocaleMessages = Readonly<Record<string, Readonly<Record<string, string>>>>

/** Formats messages in one locale. What `useVIntl()` returned; views get it from `I18n`. */
export interface VIntlFormatters {
	/**
	 * The message in the current locale, else in `FALLBACK_LOCALE`, else its `defaultMessage`
	 * formatted in the current locale. A message that cannot be formatted shows as written.
	 */
	readonly formatMessage: (descriptor: MessageDescriptor, values?: MessageValues) => string
}

export interface VIntl extends VIntlFormatters {
	readonly locale: string
	/**
	 * What the old App's vue-i18n `t(id, values)` returned: the loaded message formatted in the
	 * locale it was found in, as written when formatting fails, or `id` when no locale has it.
	 */
	readonly translate: (id: string, values?: MessageValues) => string
	/** The loaded message for `id` as written, and the locale it was found in. */
	readonly raw: (id: string) => { readonly source: string; readonly locale: string } | undefined
	/** `source` formatted in `target` (the current locale by default), or `undefined` when it can't be. */
	readonly formatRich: <T>(
		source: string,
		values: RichValues<T>,
		target?: string,
	) => ReadonlyArray<string | T> | undefined
}

/**
 * The formatter for `locale` over `messages`, which holds the current locale and
 * `FALLBACK_LOCALE` once they are loaded.
 */
export function makeVIntl(
	locale: string,
	messages: LocaleMessages,
	debug?: I18nDebugContext,
): VIntl {
	// vue-i18n compiled each message once per locale. One that does not parse is shown as written.
	const compiled = new Map<string, IntlMessageFormat | undefined>()
	const compile = (source: string, target: string) => {
		const key = `${target}\u0000${source}`
		if (!compiled.has(key)) {
			let formatter: IntlMessageFormat | undefined
			try {
				formatter = new IntlMessageFormat(source, target)
			} catch {
				formatter = undefined
			}
			compiled.set(key, formatter)
		}
		return compiled.get(key)
	}
	const format = <T>(source: string, target: string, values: RichValues<T>) => {
		try {
			const formatted = compile(source, target)?.format<T>(values)
			return formatted === undefined
				? undefined
				: Array.isArray(formatted)
					? formatted
					: [formatted]
		} catch {
			return undefined
		}
	}
	/** A message formatted with plain values, or as written when it cannot be. */
	const plain = (source: string, target: string, values: MessageValues) =>
		format<never>(source, target, values)?.join('') ?? source
	const raw: VIntl['raw'] = (id) => {
		for (const target of [locale, FALLBACK_LOCALE]) {
			const source = Object.hasOwn(messages, target) ? messages[target]?.[id] : undefined
			if (typeof source === 'string') return { source, locale: target }
		}
		return undefined
	}
	const translate: VIntl['translate'] = (id, values = {}) => {
		const found = raw(id)
		return found ? plain(found.source, found.locale, values) : id
	}
	return {
		locale,
		translate,
		formatMessage: (descriptor, values = {}) => {
			const translation = translate(descriptor.id, values)
			const result =
				translation && translation !== descriptor.id
					? translation
					: plain(descriptor.defaultMessage ?? descriptor.id, locale, values)
			if (debug) {
				const debugState = debug.atoms.get(i18nDebugAtom)
				if (debugState.enabled) {
					debug.registry.register({
						key: descriptor.id,
						value: result,
						...(descriptor.defaultMessage !== undefined
							? { defaultMessage: descriptor.defaultMessage }
							: {}),
						timestamp: Date.now(),
					})
					if (debugState.keyReveal) return `\u300C${descriptor.id}\u300D`
				}
			}
			return result
		},
		raw,
		formatRich: (source, values, target = locale) => format(source, target, values),
	}
}
