import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import HeartIcon from '@modrinth/assets/icons/heart.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntl } from '../../composables/i18n.ts'
import { formatTag } from '../../utils/tag-messages.ts'
import { Avatar } from '../base/Avatar.ts'
import { PageHeader } from '../base/page-header/index.ts'
import { PageHeaderMetadata } from '../base/page-header/metadata/index.ts'
import { PageHeaderMetadataItem } from '../base/page-header/metadata/page-header-metadata-item.ts'
import { PageHeaderActions } from '../base/page-header/page-header-actions.ts'
import { TagItem } from '../base/TagItem.ts'
import { ProjectStatusBadge } from './ProjectStatusBadge.ts'
import { ServerOnlinePlayers, ServerRecentPlays } from './server/ServerCardParts.ts'

const messages = defineMessages({
	downloadsStat: {
		id: 'project.stats.downloads-label',
		defaultMessage: '{count, plural, one {download} other {downloads}}',
	},
	followersStat: {
		id: 'project.stats.followers-label',
		defaultMessage: '{count, plural, one {follower} other {followers}}',
	},
})

/** A compact count, with the full one in the tooltip. */
const numberItem = <M>(
	h: Html.H<M>,
	{
		intl,
		key,
		icon,
		value,
		label,
	}: {
		readonly intl: VIntl
		readonly key: string
		readonly icon: typeof DownloadIcon
		readonly value: number
		readonly label: string
	},
) => {
	const compact = new Intl.NumberFormat(intl.locale, {
		notation: 'compact',
		maximumFractionDigits: 1,
	}).format(value)
	return PageHeaderMetadataItem(h, {
		key,
		icon,
		tooltip: new Intl.NumberFormat(intl.locale).format(value),
		children: [
			h.span
				.class('inline-flex items-baseline gap-1')
				.children(h.span.children(compact), h.span.children(label)),
		],
	})
}

/**
 * The header of a project page: icon, title, summary, downloads, followers, categories, and
 * the `actions` beside them. A category sends `onCategory`.
 */
export const ProjectPageHeader = <M, R = never>(
	h: Html.H<M>,
	{
		intl,
		project,
		onCategory,
		server,
		status,
		actions,
	}: {
		readonly intl: VIntl
		readonly project: {
			readonly id: string
			readonly title: string
			readonly description: string
			readonly iconUrl?: string | null | undefined
			readonly rawIconUrl?: string | null | undefined
			readonly downloads: number
			readonly followers: number
			readonly categories: ReadonlyArray<string>
		}
		readonly onCategory: (category: string) => M
		/**
		 * A server project shows its live players and plays where downloads and followers go, and
		 * null shows neither.
		 */
		readonly server?:
			| {
					readonly onlinePlayers: number
					readonly statusOnline: boolean
					readonly recentPlays: number
			  }
			| null
			| undefined
		/** Said beside the title, for a project that is not public. */
		readonly status?: string | undefined
		readonly actions: View.Children<M, R>
	},
) =>
	PageHeader(h, {
		title: project.title,
		summary: project.description,
		leading: [
			Avatar(h, {
				key: 'icon',
				props: {
					src: project.iconUrl ?? null,
					rawSrc: project.rawIconUrl ?? null,
					alt: project.title,
					tintBy: project.id,
					size: '96px',
				},
			}),
		],
		badges: status === undefined ? undefined : [ProjectStatusBadge(h, { intl, status })],
		metadata: [
			PageHeaderMetadata(h).children(
				server === undefined
					? [
							numberItem(h, {
								intl,
								key: 'downloads',
								icon: DownloadIcon,
								value: project.downloads,
								label: intl.formatMessage(messages.downloadsStat, { count: project.downloads }),
							}),
							numberItem(h, {
								intl,
								key: 'followers',
								icon: HeartIcon,
								value: project.followers,
								label: intl.formatMessage(messages.followersStat, { count: project.followers }),
							}),
						]
					: server !== null &&
							h.div.class('flex flex-wrap items-center gap-2 gap-y-1').children(
								ServerOnlinePlayers(h, {
									key: 'header',
									intl,
									online: server.onlinePlayers,
									statusOnline: server.statusOnline,
									labeled: true,
								}),
								ServerRecentPlays(h, {
									key: 'header',
									intl,
									recentPlays: server.recentPlays,
									labeled: true,
								}),
							),
				project.categories.length > 0 &&
					PageHeaderMetadataItem(h, {
						key: 'categories',
						class: 'hidden !text-wrap md:flex',
						children: [
							h.div.class('flex min-w-0 flex-wrap gap-2').children(
								project.categories.map((category) =>
									TagItem(h, { onClick: onCategory(category) })
										.key(category)
										.children(formatTag(intl.formatMessage, category)),
								),
							),
						],
					}),
			),
		],
		actions: [PageHeaderActions(h).children(actions)],
	})
