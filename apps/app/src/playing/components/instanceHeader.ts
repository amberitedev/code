import type { Instance, ServerStatus } from '@amberite/contracts/engine'
import { PageHeaderMetadataItem } from '@amberite/ui/components/base/page-header/metadata/page-header-metadata-item'
import { PageHeaderBadgeItem } from '@amberite/ui/components/base/page-header/page-header-badge-item'
import { getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { TagItem } from '@amberite/ui/components/base/TagItem'
import {
	ServerOnlinePlayers,
	ServerPing,
	ServerRegion,
} from '@amberite/ui/components/project/server/ServerCardParts'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { useRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ClockIcon from '@modrinth/assets/icons/clock.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import SignalIcon from '@modrinth/assets/icons/signal.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import TimerIcon from '@modrinth/assets/icons/timer.svg?view'
import UnknownIcon from '@modrinth/assets/icons/unknown.svg?view'
import type { Html } from 'effect/ui/html'

import { loaderLabel, playtimeLabel, timePlayed } from '../instance.ts'

const messages = defineMessages({
	locked: { id: 'instance.header-badge.locked', defaultMessage: 'Locked' },
	lockedLabel: {
		id: 'instance.header-badge.locked-label',
		defaultMessage: 'Locked instance information',
	},
	shared: { id: 'instance.header-badge.shared', defaultMessage: 'Shared' },
	sharedLabel: {
		id: 'instance.header-badge.shared-label',
		defaultMessage: 'Shared instance information',
	},
	memberTooltip: {
		id: 'instance.shared-instance.tooltip',
		defaultMessage: "This instance's content is being managed by someone else.",
	},
	ownerTooltip: {
		id: 'instance.shared-instance.owner-tooltip',
		defaultMessage: "This instance's content is being shared to other users.",
	},
	loaderTooltip: {
		id: 'instance.metadata.loader-tooltip',
		defaultMessage: 'Mod loader and Minecraft version',
	},
	playtimeTooltip: { id: 'instance.metadata.playtime-tooltip', defaultMessage: 'Total playtime' },
	neverPlayed: { id: 'instance.playtime.never-played', defaultMessage: 'Never played' },
	lastPlayed: { id: 'instance.last-played', defaultMessage: 'Last played' },
	serverOnline: { id: 'project.server.status.online', defaultMessage: 'Online' },
	serverOffline: { id: 'project.server.status.offline', defaultMessage: 'Offline' },
	serverUnknown: { id: 'app.instance.server.status.unknown', defaultMessage: 'Status unknown' },
})

/** Whether an instance is locked or shared, beside its name in a page header. */
export const instanceBadge = <M>(h: Html.H<M>, intl: VIntl, instance: Instance) => {
	const t = intl.formatMessage
	if (instance.launchBlocked)
		return PageHeaderBadgeItem(h, {
			icon: LockIcon,
			ariaLabel: t(messages.lockedLabel),
			class: '!border-orange !bg-highlight-orange !text-orange',
			children: [t(messages.locked)],
		})
	if (instance.sharedInstance === null || instance.quarantined) return undefined
	return PageHeaderBadgeItem(h, {
		key: 'shared',
		class: '!border-blue !bg-highlight-blue !text-blue',
		tooltip: t(
			instance.sharedInstance.role === 'owner' ? messages.ownerTooltip : messages.memberTooltip,
		),
		ariaLabel: t(messages.sharedLabel),
		children: [
			t(messages.shared),
			UnknownIcon(h).class('block size-4 shrink-0 text-current').attr('aria-hidden', 'true'),
		],
	})
}

/** The loader and Minecraft version of an instance or a server, in a page header. */
export const loaderItem = <M>(h: Html.H<M>, intl: VIntl, instance: Instance) =>
	PageHeaderMetadataItem(h, {
		key: 'loader',
		icon: getLoaderIcon(instance.loader),
		tooltip: intl.formatMessage(messages.loaderTooltip),
		children: [loaderLabel(instance)],
	})

/** The server an instance plays, as its page header tells it. */
export interface PlayedServer {
	/** Where Minecraft joins it, null while that is unknown. */
	readonly address: string | null
	readonly region: string | null
	/** Whether a server on one of the account's Cores runs. Undefined for any other server. */
	readonly running?: boolean | null
}

/** Who is on the server an instance plays, where it is and whether it runs, and the time played. */
export const serverItems = <M>(
	h: Html.H<M>,
	intl: VIntl,
	instance: Instance,
	{ region, running }: PlayedServer,
	{
		pinged,
		status,
		showPlayTime,
	}: {
		/** The ping answered, or found the server offline. */
		readonly pinged: boolean
		readonly status: ServerStatus | null
		readonly showPlayTime: boolean
	},
) => {
	const t = intl.formatMessage
	const online = status?.players?.online
	const ping = status?.ping ?? undefined
	return [
		pinged &&
			online !== undefined &&
			PageHeaderMetadataItem(h, {
				key: 'players',
				children: [
					ServerOnlinePlayers(h, {
						key: 'instance',
						intl,
						online,
						statusOnline: status !== null,
					}),
				],
			}),
		PageHeaderMetadataItem(h, {
			key: 'server',
			children: [
				region !== null && ServerRegion(h, { intl, region }),
				running !== undefined
					? TagItem(h)
							.class(
								'w-max border border-solid !font-medium',
								running === true && 'border-green bg-highlight-green text-green',
								running === false && 'border-red bg-highlight-red text-red',
							)
							.children(
								SignalIcon(h),
								t(
									running === null
										? messages.serverUnknown
										: running
											? messages.serverOnline
											: messages.serverOffline,
								),
							)
					: !pinged &&
						SpinnerIcon(h)
							.class('size-4')
							.attrs({ role: 'status', 'aria-label': t(commonMessages.loadingLabel) }),
				(running === undefined ? pinged : ping !== undefined) &&
					ServerPing(h, {
						intl,
						...(ping !== undefined && { ping }),
						statusOnline: status !== null,
					}),
			],
		}),
		showPlayTime &&
			PageHeaderMetadataItem(h, {
				key: 'playtime',
				icon: TimerIcon,
				tooltip: t(messages.playtimeTooltip),
				children: [playtimeLabel(intl, timePlayed(instance)) ?? t(messages.neverPlayed)],
			}),
	]
}

/** How long an instance was played, and when last. */
export const playedItems = <M>(
	h: Html.H<M>,
	intl: VIntl,
	instance: Instance,
	{ showPlayTime }: { readonly showPlayTime: boolean },
) => {
	const playtime = showPlayTime ? playtimeLabel(intl, timePlayed(instance)) : undefined
	const lastPlayed = instance.lastPlayed?.epochMilliseconds
	return [
		playtime !== undefined &&
			PageHeaderMetadataItem(h, {
				key: 'playtime',
				icon: TimerIcon,
				tooltip: intl.formatMessage(messages.playtimeTooltip),
				children: [playtime],
			}),
		PageHeaderMetadataItem(h, {
			key: 'last-played',
			icon: ClockIcon,
			tooltip:
				lastPlayed === undefined
					? intl.formatMessage(messages.lastPlayed)
					: useFormatDateTime(intl, { dateStyle: 'medium', timeStyle: 'short' })(lastPlayed),
			children: [
				lastPlayed === undefined
					? intl.formatMessage(messages.neverPlayed)
					: `${intl.formatMessage(messages.lastPlayed)} ${useRelativeTime(intl)(lastPlayed)}`,
			],
		}),
	]
}
