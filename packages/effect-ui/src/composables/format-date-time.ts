import { DateTime } from 'effect'

import { LRUCache } from 'lru-cache'

import type { VIntl } from './i18n.ts'

const formatterCache = new LRUCache<string, Intl.DateTimeFormat>({ max: 40 })

function getFormatter(locale: string, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
	let cacheKey = locale
	if (options) {
		const entries = Object.entries(options)
			.filter(([, value]) => value !== undefined)
			.sort()
			.map(([key, value]) => `${key}=${String(value)}`)
		cacheKey = [locale, ...entries].join(':')
	}

	let formatter = formatterCache.get(cacheKey)
	if (!formatter) {
		formatter = new Intl.DateTimeFormat(locale, options)
		formatterCache.set(cacheKey, formatter)
	}
	return formatter
}

export function formatDateTime(
	locale: string | Pick<VIntl, 'locale'>,
	date?: Date | number | string,
	options?: Intl.DateTimeFormatOptions,
): string {
	const resolvedLocale = typeof locale === 'string' ? locale : locale.locale
	const resolvedDate =
		typeof date === 'number' || typeof date === 'string'
			? DateTime.toDate(DateTime.makeUnsafe(date))
			: date
	return getFormatter(resolvedLocale, options).format(resolvedDate)
}

export function useFormatDateTime(
	locale: string | Pick<VIntl, 'locale'>,
	options?: Intl.DateTimeFormatOptions,
): (date?: Date | number | string) => string {
	const resolvedLocale = typeof locale === 'string' ? locale : locale.locale
	return (date?: Date | number | string) => formatDateTime(resolvedLocale, date, options)
}
