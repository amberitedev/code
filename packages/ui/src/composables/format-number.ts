import { LRUCache } from 'lru-cache'

import { LOCALES, type VIntl } from './i18n.ts'

const formatterCache = new LRUCache<string, Intl.NumberFormat>({ max: 15 })

type Locale = string | Pick<VIntl, 'locale'>
const localeOf = (locale: Locale) => (typeof locale === 'string' ? locale : locale.locale)

/** `useFormatNumber(intl)(1234567)` is `1,234,567`. */
export function useFormatNumber(locale: Locale) {
	const resolved = localeOf(locale)
	return (value: number | bigint): string => getStandardFormatter(resolved).format(value)
}

/**
 * `formatCompactNumber(1234567)` is `1.23M`. Use `formatCompactNumberPlural` for the value of a
 * `{count, plural, ...}` around it.
 */
export function useCompactNumber(locale: Locale) {
	const resolved = localeOf(locale)

	function formatCompactNumber(value: number | bigint): string {
		if (value < 10_000) return getStandardFormatter(resolved).format(value)
		if (value < 1_000_000) return getCompactFormatter(resolved, 1).format(value)
		return getCompactFormatter(resolved, 2).format(value)
	}

	function formatCompactNumberPlural(value: number | bigint): number | bigint {
		if (value < 10_000) return value
		return LOCALES.find((l) => l.code === resolved)?.compactNumberPlural ?? NaN
	}

	return { formatCompactNumber, formatCompactNumberPlural }
}

function getStandardFormatter(locale: string): Intl.NumberFormat {
	const cacheKey = `${locale}:standard`
	let formatter = formatterCache.get(cacheKey)
	if (!formatter) {
		formatter = new Intl.NumberFormat(locale)
		formatterCache.set(cacheKey, formatter)
	}
	return formatter
}

function getCompactFormatter(locale: string, maximumFractionDigits: number): Intl.NumberFormat {
	const cacheKey = `${locale}:compact:${maximumFractionDigits}`
	let formatter = formatterCache.get(cacheKey)
	if (!formatter) {
		formatter = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits })
		formatterCache.set(cacheKey, formatter)
	}
	return formatter
}
