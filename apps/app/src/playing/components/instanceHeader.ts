import type { Instance } from '@amberite/contracts/engine'
import { PageHeaderMetadataItem } from '@amberite/ui/components/base/page-header/metadata/page-header-metadata-item'
import { PageHeaderBadgeItem } from '@amberite/ui/components/base/page-header/page-header-badge-item'
import { getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { formatRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import ClockIcon from '@modrinth/assets/icons/clock.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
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

/** How long an instance was played, and when last. */
export const playedItems = <M>(
	h: Html.H<M>,
	intl: VIntl,
	instance: Instance,
	{ showPlayTime }: { readonly showPlayTime: boolean },
) => {
	const playtime = showPlayTime ? playtimeLabel(intl, timePlayed(instance)) : undefined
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
			tooltip: intl.formatMessage(messages.lastPlayed),
			children: [
				instance.lastPlayed === null
					? intl.formatMessage(messages.neverPlayed)
					: formatRelativeTime(
							instance.lastPlayed.epochMilliseconds,
							new Intl.RelativeTimeFormat(intl.locale, { numeric: 'auto' }),
						),
			],
		}),
	]
}
