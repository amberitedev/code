import './ProjectCard.css'

import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { VIntl } from '../../../composables/i18n.ts'
import { AutoLink } from '../../base/AutoLink.ts'
import { Avatar } from '../../base/Avatar.ts'
import { SmartClickable } from '../../base/SmartClickable.ts'
import {
	ServerModpackContent,
	ServerOnlinePlayers,
	ServerPing,
	ServerRecentPlays,
	ServerRegion,
} from '../server/ServerCardParts.ts'
import { ProjectCardAuthor, type ProjectCardAuthorDetails } from './ProjectCardAuthor.ts'
import { ProjectCardDate } from './ProjectCardDate.ts'
import { ProjectCardEnvironment } from './ProjectCardEnvironment.ts'
import { ProjectStatusBadge } from '../ProjectStatusBadge.ts'
import { ProjectCardStats } from './ProjectCardStats.ts'
import { ProjectCardTags } from './ProjectCardTags.ts'
import { ProjectCardTitle } from './ProjectCardTitle.ts'

const cardClass =
	'w-full h-full card-surface overflow-hidden transition-all smart-clickable:outline-on-focus smart-clickable:highlight-on-hover'

/**
 * A search result in the list layout: icon, title and author, summary, tags, stats and the date,
 * with `actions` (buttons) beside them. `link` makes the whole card clickable.
 */
export const ProjectCard = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		intl,
		link,
		iconUrl,
		title,
		author,
		status,
		summary,
		tags,
		allTags,
		excludeLoaders,
		deprioritizedTags,
		downloads,
		followers,
		date,
		dateType,
		environment,
		actions,
		tintBy,
		maxTags,
		server,
	}: {
		readonly key: string
		readonly intl: VIntl
		readonly link?: string | undefined
		readonly iconUrl?: string | null | undefined
		readonly title: string
		readonly author?: ProjectCardAuthorDetails | undefined
		/** Who can see the project, such as `approved`. */
		readonly status?: string | undefined
		readonly summary?: string | undefined
		readonly tags?: ReadonlyArray<string> | undefined
		readonly allTags?: ReadonlyArray<string> | undefined
		readonly excludeLoaders?: boolean | undefined
		readonly deprioritizedTags?: ReadonlyArray<string> | undefined
		readonly downloads?: number | undefined
		readonly followers?: number | undefined
		/** Epoch milliseconds. */
		readonly date?: number | undefined
		readonly dateType?: 'updated' | 'published' | undefined
		/** A v3 `environment` value such as `client_or_server`. */
		readonly environment?: string | undefined
		readonly actions?: View.Content<M, R> | undefined
		readonly tintBy?: string | undefined
		/** Overrides the number of tags shown. */
		readonly maxTags?: number | undefined
		/** A server project's stats, shown ahead of its tags. */
		readonly server?:
			| {
					readonly online: number
					readonly statusOnline: boolean
					readonly recentPlays: number
					/** Milliseconds, once the App has pinged the server. */
					readonly ping?: number | undefined
					readonly region?: string | null | undefined
					readonly modpack?:
						| {
								readonly name: string
								readonly icon: string | null | undefined
								readonly custom: boolean
								/** The page of the modpack's own project, when it is another than the server's. */
								readonly link?: string | undefined
						  }
						| undefined
			  }
			| undefined
	},
) => {
	const hasActions = actions !== undefined
	const env =
		environment === undefined ? undefined : ProjectCardEnvironment(h, { intl, environment })
	return h.div
		.key(key)
		.attr('role', 'listitem')
		.class('project-card-container w-full')
		.children(
			SmartClickable(h, {
				class: 'w-full',
				clickable:
					link === undefined
						? undefined
						: AutoLink(h, { to: link }).class(
								'rounded-xl outline-none no-click-animation custom-focus-indicator',
							),
				children: [
					h.div
						.class(
							cardClass,
							'p-4 grid grid-project-card-list gap-x-3 gap-y-2',
							hasActions && 'has-actions',
						)
						.children(
							Avatar(h, {
								key: `icon:${key}`,
								props: {
									src: iconUrl ?? null,
									alt: title,
									size: '100px',
									noShadow: true,
									...(tintBy === undefined ? {} : { tintBy }),
									class: 'project-card__icon grid-project-card-list__icon ease-brightness',
								},
							}),
							h.div
								.class('flex flex-col gap-2 grid-project-card-list__info')
								.children(
									h.div
										.class('flex gap-2 items-center')
										.children(
											ProjectCardTitle(h, { title }),
											author && ProjectCardAuthor(h, { author }),
											status !== undefined && ProjectStatusBadge(h, { intl, status }),
										),
									h.div
										.class('project-card-summary m-0 font-normal line-clamp-2')
										.children(summary),
								),
							hasActions &&
								h.div
									.class(
										'flex gap-1 shrink-0 ml-auto empty:hidden smart-clickable:allow-pointer-events grid-project-card-list__actions',
									)
									.children(actions),
							h.div
								.class(
									'flex flex-col gap-3 items-end shrink-0 ml-auto empty:hidden grid-project-card-list__stats',
									hasActions && 'mt-3',
								)
								.children(
									(downloads !== undefined || followers !== undefined) &&
										h.div.class('flex items-center gap-3').children(
											ProjectCardStats(h, {
												key,
												intl,
												...(downloads === undefined ? {} : { downloads }),
												...(followers === undefined ? {} : { followers }),
											}),
										),
									date !== undefined &&
										dateType !== undefined &&
										ProjectCardDate(h, { key, intl, date, type: dateType }),
								),
							h.div.class('mt-auto flex items-center gap-3 grid-project-card-list__tags').children(
								h.div.class('flex items-center gap-2 w-full').children(
									server &&
										ServerOnlinePlayers(h, {
											key,
											intl,
											online: server.online,
											statusOnline: server.statusOnline,
										}),
									server && ServerRecentPlays(h, { key, intl, recentPlays: server.recentPlays }),
									h.div.class('flex items-center gap-1').children(
										server?.ping && server.statusOnline
											? ServerPing(h, { intl, ping: server.ping, statusOnline: true })
											: undefined,
										server?.region && ServerRegion(h, { intl, region: server.region }),
										env,
										tags &&
											ProjectCardTags(h, {
												key,
												intl,
												tags,
												...(allTags === undefined
													? {}
													: { extraTags: allTags.filter((tag) => !tags.includes(tag)) }),
												...(excludeLoaders === undefined ? {} : { excludeLoaders }),
												...(deprioritizedTags === undefined ? {} : { deprioritizedTags }),
												maxTags: (maxTags ?? (hasActions ? 4 : 5)) + (environment ? 0 : 1),
											}),
									),
									server?.modpack && ServerModpackContent(h, { key, intl, ...server.modpack }),
								),
							),
						),
				],
			}),
		)
}
