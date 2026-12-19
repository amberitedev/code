import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import HeartIcon from '@modrinth/assets/icons/heart.svg?view'
import type { Html } from 'effect/ui/html'

import type { VIntl } from '../../../composables/i18n.ts'
import { useCompactNumber } from '../../../composables/format-number.ts'

/** A project card's download and follower counts. */
export const ProjectCardStats = <M>(
	h: Html.H<M>,
	{
		intl,
		downloads,
		followers,
	}: { readonly intl: VIntl; readonly downloads?: number; readonly followers?: number },
) => {
	const { formatCompactNumber } = useCompactNumber(intl)
	const stat = (icon: typeof DownloadIcon, value: number) =>
		h.div
			.class('flex items-center gap-2 smart-clickable:allow-pointer-events')
			.children(
				icon(h).class('size-5 shrink-0'),
				h.span.class('font-medium').children(formatCompactNumber(value)),
			)
	return [
		downloads !== undefined && stat(DownloadIcon, downloads).key('downloads'),
		followers !== undefined && stat(HeartIcon, followers).key('followers'),
	]
}
