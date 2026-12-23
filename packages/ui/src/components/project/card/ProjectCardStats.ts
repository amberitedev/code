import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import HeartIcon from '@modrinth/assets/icons/heart.svg?view'
import type { Html } from 'effect/ui/html'

import type { MessageDescriptor, VIntl } from '../../../composables/i18n.ts'
import { useCompactNumber } from '../../../composables/format-number.ts'
import { commonMessages } from '../../../utils/common-messages.ts'
import { CardTip } from './CardTip.ts'

/** A project card's download and follower counts. */
export const ProjectCardStats = <M>(
	h: Html.H<M>,
	{
		key,
		intl,
		downloads,
		followers,
	}: {
		/** Tells this card's tooltips from another card's. */
		readonly key: string
		readonly intl: VIntl
		readonly downloads?: number
		readonly followers?: number
	},
) => {
	const { formatCompactNumber } = useCompactNumber(intl)
	const stat = (
		id: string,
		icon: typeof DownloadIcon,
		value: number,
		message: MessageDescriptor,
	) => {
		const text = intl.formatMessage(message, { count: value })
		return CardTip(h, {
			key: `${id}:${key}`,
			text: text.charAt(0).toUpperCase() + text.slice(1),
			class: 'flex items-center gap-2 smart-clickable:allow-pointer-events',
			children: [
				icon(h).class('size-5 shrink-0'),
				h.span.class('font-medium').children(formatCompactNumber(value)),
			],
		})
	}
	return [
		downloads !== undefined &&
			stat('downloads', DownloadIcon, downloads, commonMessages.projectDownloads),
		followers !== undefined &&
			stat('followers', HeartIcon, followers, commonMessages.projectFollowers),
	]
}
