import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { Instance } from '@amberite/contracts/engine'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { PageHeader } from '@amberite/ui/components/base/page-header/index'
import { PageHeaderMetadata } from '@amberite/ui/components/base/page-header/metadata/index'
import { PageHeaderMetadataItem } from '@amberite/ui/components/base/page-header/metadata/page-header-metadata-item'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { StickyObserverMount } from '@amberite/ui/composables/sticky-observer'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import * as Effect from 'effect/Effect'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../components/InstanceIcon.ts'
import { instanceBadge, loaderItem, playedItems } from '../playing/components/instanceHeader.ts'
import { PENDING_PAGE } from '../shell/page-hold.ts'

const messages = defineMessages({
	addingServer: {
		id: 'app.browse.add-servers-to-instance',
		defaultMessage: 'Adding server to instance',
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
		backLabel: Schema.optional(Schema.String),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({ stuck: Schema.Boolean }),
	message: Message,
	events: BrowseHeaderEvents,
	reads: { intl: I18n },
	queries: { settings: { query: WatchClientSettings, args: () => ({}) } },
})
	.make({
		init: () => ({ stuck: false }),
		update: {
			Stuck: ($, { stuck }) => $.evolve({ stuck }),
			ClickedBack: ($) => $.emit(BrowseHeaderEvents.Back()),
		},
		view: (h, { stuck }) => {
			const intl = h.reads.intl
			const { instance, server, addingServer, glides } = h.props
			const showPlayTime =
				AsyncResult.isSuccess(h.queries.settings) && h.queries.settings.value.showPlayTime
			const back = h.props.backLabel ?? intl.formatMessage(commonMessages.backButton)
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
				badges: server ? [] : [instanceBadge(h, intl, instance)],
				metadata: [
					PageHeaderMetadata(h).children(
						loaderItem(h, intl, instance),
						!server && playedItems(h, intl, instance, { showPlayTime }),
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
					'sticky top-0 z-20 -mx-6 -mt-6 rounded-tl-[--radius-xl] border-0 border-solid border-surface-5 bg-surface-1 px-6 pt-6',
					stuck && 'border-t',
					h.props.class,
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
	.pipe(Component.provide(WatchClientSettings.layer))
