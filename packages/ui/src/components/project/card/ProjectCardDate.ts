import CalendarIcon from '@modrinth/assets/icons/calendar.svg?view'
import HistoryIcon from '@modrinth/assets/icons/history.svg?view'
import type { Html } from 'effect/ui/html'

import { formatRelativeTime } from '../../../composables/how-ago.ts'
import type { VIntl } from '../../../composables/i18n.ts'

/** When a project was last updated or first published, as "3 days ago". */
export const ProjectCardDate = <M>(
	h: Html.H<M>,
	{
		intl,
		date,
		type,
	}: { readonly intl: VIntl; readonly date: number; readonly type: 'updated' | 'published' },
) => {
	const text = formatRelativeTime(
		date,
		new Intl.RelativeTimeFormat(intl.locale, { numeric: 'auto' }),
	)
	return h.div
		.class('flex items-center gap-2 smart-clickable:allow-pointer-events')
		.children(
			(type === 'updated' ? HistoryIcon : CalendarIcon)(h).class('size-5 shrink-0'),
			text.charAt(0).toUpperCase() + text.slice(1),
		)
}
