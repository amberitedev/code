import CalendarIcon from '@modrinth/assets/icons/calendar.svg?view'
import HistoryIcon from '@modrinth/assets/icons/history.svg?view'
import type { Html } from 'effect/ui/html'

import { formatRelativeTime } from '../../../composables/how-ago.ts'
import { defineMessages, type VIntl } from '../../../composables/i18n.ts'
import { CardTip } from './CardTip.ts'

const messages = defineMessages({
	updated: { id: 'project-card.date.updated.tooltip', defaultMessage: 'Updated {date}' },
	published: { id: 'project-card.date.published.tooltip', defaultMessage: 'Published {date}' },
})

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** When a project was last updated or first published, as "3 days ago". */
export const ProjectCardDate = <M>(
	h: Html.H<M>,
	{
		key,
		intl,
		date,
		type,
	}: {
		/** Tells this card's tooltip from another card's. */
		readonly key: string
		readonly intl: VIntl
		readonly date: number
		readonly type: 'updated' | 'published'
	},
) => {
	const text = formatRelativeTime(
		date,
		new Intl.RelativeTimeFormat(intl.locale, { numeric: 'auto' }),
	)
	const full = Number.isFinite(date)
		? new Intl.DateTimeFormat(intl.locale, { timeStyle: 'short', dateStyle: 'long' }).format(date)
		: ''
	return CardTip(h, {
		key: `date:${key}`,
		text: capitalize(intl.formatMessage(messages[type], { date: full })),
		class: 'flex items-center gap-2 smart-clickable:allow-pointer-events',
		children: [
			(type === 'updated' ? HistoryIcon : CalendarIcon)(h).class('size-5 shrink-0'),
			capitalize(text),
		],
	})
}
