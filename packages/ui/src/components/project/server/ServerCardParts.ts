import OnlineIndicatorIcon from '@modrinth/assets/icons/online-indicator.svg?view'
import PlayIcon from '@modrinth/assets/icons/play.svg?view'
import SignalIcon from '@modrinth/assets/icons/signal.svg?view'
import type { Html } from 'effect/ui/html'

import { useCompactNumber, useFormatNumber } from '../../../composables/format-number.ts'
import { defineMessages, type VIntl } from '../../../composables/i18n.ts'
import { commonMessages } from '../../../utils/common-messages.ts'
import { regionOverrides } from '../../../utils/regions.ts'
import { SERVER_REGIONS } from '../../../utils/server-search.ts'
import { Avatar } from '../../base/Avatar.ts'
import { TagItem } from '../../base/TagItem.ts'
import { HoverTip } from '../../floating/HoverTip.ts'
import { Tooltip } from '../../floating/Tooltip.ts'
import { CardTip } from '../card/CardTip.ts'

const messages = defineMessages({
	ping: { id: 'project.server.ping.ms', defaultMessage: '{ping, number} ms' },
	offline: { id: 'project.server.status.offline', defaultMessage: 'Offline' },
	offlineTooltip: {
		id: 'project.server.status.offline.tooltip',
		defaultMessage: 'Server is offline',
	},
	regionTooltip: {
		id: 'project.server.region.tooltip',
		defaultMessage: 'Server hosted in {regionName}',
	},
	customModpack: {
		id: 'project.server.customModpackTooltip',
		defaultMessage: 'This project uses a custom modpack',
	},
})

/** The green (or red, when the last ping failed) dot and the number of players online. */
export const ServerOnlinePlayers = <M>(
	h: Html.H<M>,
	{
		key,
		intl,
		online,
		statusOnline,
		labeled = false,
	}: {
		/** Tells this card's tooltip from another card's. */
		readonly key: string
		readonly intl: VIntl
		readonly online: number
		readonly statusOnline: boolean
		/** Writes "21 online", as the project page header does, instead of the bare count. */
		readonly labeled?: boolean
	},
) => {
	const { formatCompactNumber, formatCompactNumberPlural } = useCompactNumber(intl)
	return CardTip(h, {
		key: `online:${key}`,
		text: intl.formatMessage(commonMessages.projectOnlinePlayerCountTooltip, {
			count: formatCompactNumber(online),
			countPlural: formatCompactNumberPlural(online),
		}),
		class: 'flex items-center gap-1 smart-clickable:allow-pointer-events w-max',
		children: [
			OnlineIndicatorIcon(h).style({
				'--_color-inner': statusOnline ? 'var(--color-green)' : 'var(--color-red)',
				'--_color-outer': statusOnline
					? 'var(--color-green-highlight)'
					: 'var(--color-red-highlight)',
			}),
			labeled
				? intl.formatMessage(commonMessages.projectOnlinePlayerCount, { count: online })
				: useFormatNumber(intl)(online),
		],
	})
}

/** How often Modrinth's players joined the server in the past two weeks. */
export const ServerRecentPlays = <M>(
	h: Html.H<M>,
	{
		key,
		intl,
		recentPlays,
		labeled = false,
	}: {
		/** Tells this card's tooltip from another card's. */
		readonly key: string
		readonly intl: VIntl
		readonly recentPlays: number
		/** Writes "3.8K recent plays", as the project page header does, instead of the bare count. */
		readonly labeled?: boolean
	},
) => {
	const { formatCompactNumber, formatCompactNumberPlural } = useCompactNumber(intl)
	return CardTip(h, {
		key: `plays:${key}`,
		text: intl.formatMessage(commonMessages.projectRecentPlaysTooltip, {
			count: formatCompactNumber(recentPlays),
			countPlural: formatCompactNumberPlural(recentPlays),
		}),
		class: 'flex items-center gap-1 smart-clickable:allow-pointer-events w-max',
		children: [
			PlayIcon(h),
			labeled
				? intl.formatMessage(commonMessages.projectRecentPlays, {
						count: formatCompactNumber(recentPlays),
						countPlural: formatCompactNumberPlural(recentPlays),
					})
				: formatCompactNumber(recentPlays),
		],
	})
}

/** The server's round trip in milliseconds, green when quick and red when slow; "Offline" without one. */
export const ServerPing = <M>(
	h: Html.H<M>,
	{
		intl,
		ping,
		statusOnline,
	}: {
		readonly intl: VIntl
		readonly ping?: number
		readonly statusOnline: boolean
	},
) =>
	ping !== undefined || statusOnline
		? TagItem(h)
				.class(
					'border !border-solid !font-medium w-max',
					ping === undefined
						? 'border-surface-5 bg-surface-4 text-secondary'
						: ping < 150
							? 'border-transparent bg-highlight-green text-green'
							: ping < 250
								? 'border-brand-blue bg-highlight-blue text-brand-blue'
								: 'border-red bg-highlight-red text-red',
				)
				.children(
					ping === undefined
						? [
								SignalIcon(h),
								intl.formatMessage({
									id: 'project.server.status.online',
									defaultMessage: 'Online',
								}),
							]
						: intl.formatMessage(messages.ping, { ping }),
				)
		: HoverTip(h, {
				key: 'offline-tip',
				text: intl.formatMessage(messages.offlineTooltip),
				trigger: TagItem(h)
					.class(
						'border !border-solid border-red bg-highlight-red text-red smart-clickable:allow-pointer-events w-max',
					)
					.children(SignalIcon(h), intl.formatMessage(messages.offline)),
			})

/** The region a server runs in: a hosting region's flag, else its name in a tag. */
export const ServerRegion = <M>(
	h: Html.H<M>,
	{
		intl,
		region,
	}: {
		readonly intl: VIntl
		readonly region: string
	},
) => {
	const hosting = regionOverrides[region.replace(/-public$/, '') as keyof typeof regionOverrides]
	const known = SERVER_REGIONS[region as keyof typeof SERVER_REGIONS]
	const name = hosting
		? intl.formatMessage(hosting.name)
		: known
			? intl.formatMessage(known)
			: region
	return hosting
		? HoverTip(h, {
				key: 'region-tip',
				text: name,
				labelled: false,
				trigger: h.span
					.class('flex smart-clickable:allow-pointer-events')
					.children(
						h.img
							.attr('src', hosting.flag)
							.attr('alt', name)
							.class('h-4 w-6 rounded-sm object-cover'),
					),
			})
		: HoverTip(h, {
				key: 'region-tip',
				text: intl.formatMessage(messages.regionTooltip, { regionName: name }),
				trigger: TagItem(h).class('smart-clickable:allow-pointer-events').children(name),
			})
}

/** The modpack a server runs, with its icon. With a `link` it opens the modpack's page. */
export const ServerModpackContent = <M>(
	h: Html.H<M>,
	{
		key,
		intl,
		name,
		icon,
		custom,
		link,
	}: {
		/** Tells this icon from another card's. */
		readonly key: string
		readonly intl: VIntl
		readonly name: string
		readonly icon: string | null | undefined
		/** The server project is its own modpack. */
		readonly custom: boolean
		readonly link?: string | undefined
	},
) =>
	Tooltip(h, {
		key: `modpack-tip:${key}`,
		text: custom ? intl.formatMessage(messages.customModpack) : name,
		trigger: h.a
			.attr('href', link)
			.attr('tabindex', link === undefined ? '0' : undefined)
			.class(
				'flex gap-1.5 items-center flex-shrink overflow-hidden smart-clickable:allow-pointer-events text-primary',
				link !== undefined && 'hover:underline cursor-pointer',
			)
			.children(
				Avatar(h, {
					key: `modpack-icon:${key}`,
					props: { src: icon ?? null, alt: '', size: '24px' },
				}),
				h.span.class('truncate font-medium').children(name),
			),
	})
