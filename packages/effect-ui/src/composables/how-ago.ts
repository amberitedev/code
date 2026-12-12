import { epochMillis, nowMillis } from '../utils/clock.ts'
import { LRUCache } from 'lru-cache'

import { LOCALES, type VIntl } from './i18n.ts'

const formatterCache = new LRUCache<string, Intl.RelativeTimeFormat>({ max: 15 })
const MS_PER_DAY = 24 * 60 * 60 * 1000

export function daysLeft(end: Date | number, now = nowMillis()): number {
	const endTime = end instanceof Date ? end.getTime() : end
	return Math.max(0, Math.ceil((endTime - now) / MS_PER_DAY))
}

export function formatRelativeTime(
	value: Date | number | string | null | undefined,
	formatter: Intl.RelativeTimeFormat,
	now = nowMillis(),
): string {
	if (value == null) return ''

	const time = epochMillis(value)
	if (Number.isNaN(time)) return ''

	const diff = time - now
	const seconds = Math.round(diff / 1000)
	const minutes = Math.round(diff / 60000)
	const hours = Math.round(diff / 3600000)
	const days = Math.trunc(diff / 86400000)
	const weeks = Math.trunc(diff / 604800000)
	const months = Math.trunc(diff / 2629746000)
	const years = Math.trunc(diff / 31556952000)

	if (Math.abs(seconds) < 60) return formatter.format(seconds, 'second')
	if (Math.abs(minutes) < 60) return formatter.format(minutes, 'minute')
	if (Math.abs(hours) < 48) return formatter.format(hours, 'hour')
	if (Math.abs(months) < 1) return formatter.format(days, 'day')
	if (Math.abs(months) < 3) return formatter.format(weeks, 'week')
	if (Math.abs(months) < 24) return formatter.format(months, 'month')
	return formatter.format(years, 'year')
}

/** "3 days ago" in the reader's locale: `useRelativeTime(h.reads.intl)(date)`. */
export function useRelativeTime(
	locale: string | Pick<VIntl, 'locale'>,
	options?: Intl.RelativeTimeFormatOptions,
) {
	const resolved = typeof locale === 'string' ? locale : locale.locale
	return (value: Date | number | string | null | undefined) =>
		formatRelativeTime(value, getFormatter(resolved, options))
}

function getFormatter(
	locale: string,
	options?: Intl.RelativeTimeFormatOptions,
): Intl.RelativeTimeFormat {
	const localeDefinition = LOCALES.find((loc) => loc.code === locale)
	const numeric = options?.numeric ?? localeDefinition?.numeric ?? 'auto'
	const style = options?.style ?? 'long'
	const cacheKey = `${locale}:${numeric}:${style}`
	let formatter = formatterCache.get(cacheKey)
	if (!formatter) {
		formatter = new Intl.RelativeTimeFormat(locale, { ...options, numeric, style })
		formatterCache.set(cacheKey, formatter)
	}
	return formatter
}
