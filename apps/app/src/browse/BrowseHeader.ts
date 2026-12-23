import { Instance } from '@amberite/contracts/engine'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { PageHeader } from '@amberite/ui/components/base/page-header/index'
import { PageHeaderMetadata } from '@amberite/ui/components/base/page-header/metadata/index'
import { PageHeaderMetadataItem } from '@amberite/ui/components/base/page-header/metadata/page-header-metadata-item'
import { PageHeaderBadgeItem } from '@amberite/ui/components/base/page-header/page-header-badge-item'
import { getLoaderIcon } from '@amberite/ui/components/base/TagIcon'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { formatRelativeTime } from '@amberite/ui/composables/how-ago'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { StickyObserverMount } from '@amberite/ui/composables/sticky-observer'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ClockIcon from '@modrinth/assets/icons/clock.svg?view'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import LockIcon from '@modrinth/assets/icons/lock.svg?view'
import TimerIcon from '@modrinth/assets/icons/timer.svg?view'
import UnknownIcon from '@modrinth/assets/icons/unknown.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../components/InstanceIcon.ts'
import { loaderLabel, playtimeLabel, timePlayed } from '../playing/instance.ts'
import { PENDING_PAGE } from '../shell/page-hold.ts'

const messages = defineMessages({
	addingServer: {
		id: 'app.browse.add-servers-to-instance',
		defaultMessage: 'Adding server to instance',
	},
	neverPlayed: { id: 'instance.playtime.never-played', defaultMessage: 'Never played' },
	lastPlayed: { id: 'instance.last-played', defaultMessage: 'Last played' },
	memberTooltip: {
		id: 'instance.shared-instance.tooltip',
		defaultMessage: "This instance's content is being managed by someone else.",
	},
	ownerTooltip: {
		id: 'instance.shared-instance.owner-tooltip',
		defaultMessage: "This instance's content is being shared to other users.",
	},
})

const TIMING = { duration: 200, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' }

/**
 * Makes room for the back button beside the icon and title, which stand where the page before had
 * them. A page loads unseen first, so it plays when the page shows.
 */
const GlideIn = Mount.make('GlideInBrowseHeader', {}, (header: HTMLElement) =>
	Effect.callback<typeof Component.noop>((resume) => {
		if (matchMedia('(prefers-reduced-motion: reduce)').matches)
			return resume(Effect.succeed(Component.noop))
		const play = () => {
			header
				.querySelector('[data-glide="back"]')
				?.animate([{ width: 0, marginRight: '-1rem', opacity: 0 }, {}], TIMING)
			header.querySelector('[data-glide="heading"]')?.animate([{ opacity: 0 }, {}], TIMING)
			resume(Effect.succeed(Component.noop))
		}
		const pending = header.closest(`[${PENDING_PAGE}]`)
		if (pending === null) return play()
		const observer = new MutationObserver(() => {
			if (pending.hasAttribute(PENDING_PAGE)) return
			observer.disconnect()
			play()
		})
		observer.observe(pending, { attributeFilter: [PENDING_PAGE] })
		return Effect.sync(() => observer.disconnect())
	}),
)

const Message = UiSchema.TaggedEnum({
	Stuck: { stuck: Schema.Boolean },
	ClickedBack: {},
})

const BrowseHeaderEvents = UiSchema.TaggedEnum({ Back: {} })

/**
 * The instance or server that Browse adds to, drawn as the header of its own page with a way back.
 * It sticks to the top while the results scroll.
 */
export const BrowseHeader = Html.component({
	name: 'BrowseHeader',
	props: Schema.Struct({
		instance: Instance,
		/** It is a server on a Core. */
		server: Schema.Boolean,
		addingServer: Schema.Boolean,
		/** It was opened from that page, so it glides in from its header. */
		glides: Schema.Boolean,
	}),
	model: Schema.Struct({ stuck: Schema.Boolean }),
	message: Message,
	events: BrowseHeaderEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ stuck: false }),
	update: {
		Stuck: ($, { stuck }) => $.evolve({ stuck }),
		ClickedBack: ($) => $.emit(BrowseHeaderEvents.Back()),
	},
	view: (h, { stuck }) => {
		const intl = h.reads.intl
		const { instance, server, addingServer, glides } = h.props
		const back = intl.formatMessage(commonMessages.backButton)
		const playtime = playtimeLabel(timePlayed(instance))
		const badge = instance.launchBlocked
			? PageHeaderBadgeItem(h, {
					icon: LockIcon,
					ariaLabel: 'Locked instance information',
					class: '!border-orange !bg-highlight-orange !text-orange',
					children: ['Locked'],
				})
			: instance.sharedInstance !== null &&
				!instance.quarantined &&
				PageHeaderBadgeItem(h, {
					key: 'shared',
					class: '!border-blue !bg-highlight-blue !text-blue',
					tooltip: intl.formatMessage(
						instance.sharedInstance.role === 'owner'
							? messages.ownerTooltip
							: messages.memberTooltip,
					),
					ariaLabel: 'Shared instance information',
					children: [
						'Shared',
						UnknownIcon(h).class('block size-4 shrink-0 text-current').attr('aria-hidden', 'true'),
					],
				})
		const header = PageHeader(h, {
			title: instance.name,
			divider: false,
			bottomPadding: false,
			rowClass: 'md:items-center',
			leading: [
				h.div
					.key('back')
					.class('relative size-12 shrink-0')
					.attr('data-glide', 'back')
					.children(
						Tooltip(h, {
							key: 'back',
							text: back,
							trigger: IconButton(h, { label: back, size: 'xl' })
								.on('click', Message.ClickedBack())
								.children(LeftArrowIcon(h).attr('aria-hidden', 'true')),
						}),
					),
				!server &&
					InstanceIcon(h, {
						key: 'icon',
						props: {
							instanceId: instance.id,
							name: instance.name,
							iconPath: instance.iconPath,
							size: '64px',
						},
					}),
			],
			badges: server ? [] : [badge],
			metadata: [
				PageHeaderMetadata(h).children(
					PageHeaderMetadataItem(h, {
						key: 'loader',
						icon: getLoaderIcon(instance.loader),
						tooltip: 'Mod loader and Minecraft version',
						children: [loaderLabel(instance)],
					}),
					!server &&
						playtime !== undefined &&
						PageHeaderMetadataItem(h, {
							key: 'playtime',
							icon: TimerIcon,
							tooltip: 'Total playtime',
							children: [playtime],
						}),
					!server &&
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
					PageHeaderMetadataItem(h, {
						key: 'heading',
						children: [
							intl.formatMessage(
								addingServer ? messages.addingServer : commonMessages.installingContentLabel,
							),
						],
					}).attr('data-glide', 'heading'),
				),
			],
		})
		return h.div
			.class(
				'sticky top-0 z-20 -mx-6 -mt-6 mb-2 rounded-tl-[--radius-xl] border-0 border-solid border-surface-5 bg-surface-1 px-6 pt-6',
				stuck && 'border-t',
			)
			.onMount(
				StickyObserverMount({ label: 'BrowseHeader' }).pipe(
					Mount.map((stuck) => Message.Stuck({ stuck })),
				),
			)
			.children(
				glides ? h.div.key('glide').onMount(GlideIn({})).children(header) : header,
				h.div.class(
					'mt-4 h-px bg-surface-4 transition-[margin] duration-200 ease-out motion-reduce:transition-none',
					stuck && '-mx-6',
				),
			)
	},
})
