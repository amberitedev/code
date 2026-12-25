import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { GetProject } from '@amberite/client-runtime/queries/modrinth'
import { CoreServers } from '@amberite/client-runtime/servers'
import type { Server } from '@amberite/contracts/core'
import { Instance } from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { PageHeader } from '@amberite/ui/components/base/page-header/index'
import { PageHeaderMetadata } from '@amberite/ui/components/base/page-header/metadata/index'
import { PageHeaderMetadataItem } from '@amberite/ui/components/base/page-header/metadata/page-header-metadata-item'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { StickyObserverMount } from '@amberite/ui/composables/sticky-observer'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../components/InstanceIcon.ts'
import { CopyText } from '../CopyText.ts'
import { instanceBadge, loaderItem, playedItems } from '../playing/components/instanceHeader.ts'
import { SetupFrom } from '../routes.ts'
import { serverFacts } from '../servers/components/ServerHeader.ts'
import { ServerIcon } from '../servers/components/ServerIcon.ts'
import { copiedAddress } from '../servers/copiedAddress.ts'
import { PENDING_PAGE } from '../shell/page-hold.ts'

const messages = defineMessages({
	addingServer: {
		id: 'app.browse.add-servers-to-instance',
		defaultMessage: 'Adding server to instance',
	},
	backToInstance: { id: 'app.browse.back-to-instance', defaultMessage: 'Back to instance' },
	backToSetup: { id: 'browse.install.back-to-setup', defaultMessage: 'Back to setup' },
	cancelReset: { id: 'browse.install.cancel-reset', defaultMessage: 'Cancel reset' },
	backToServer: { id: 'browse.install.back-to-server', defaultMessage: 'Back to server' },
	afterReset: {
		id: 'browse.install.heading.reset-modpack',
		defaultMessage: 'Selecting content to install after reset',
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
	ClickedCopyAddress: { address: Schema.String },
	CopiedAddress: {},
})

const serverOf = (servers: AsyncResult.AsyncResult<ReadonlyArray<Server>, unknown>, id: string) =>
	AsyncResult.getOrElse(servers, () => []).find(({ serverId }) => serverId === id)

const BrowseHeaderEvents = UiSchema.TaggedEnum({ Back: {} })

/**
 * The instance or server that Browse adds to, drawn as the header of its own page with a way back.
 * It sticks to the top while the results scroll.
 */
export const BrowseHeader = Html.component({
	name: 'BrowseHeader',
	props: Schema.Struct({
		instance: Instance,
		/** The Core it is a server on. */
		coreId: Schema.optional(Schema.String),
		/** The server is set up with what is picked. */
		from: Schema.optional(SetupFrom),
		addingServer: Schema.Boolean,
		/** It was opened from that page, so it glides in from its header. */
		glides: Schema.Boolean,
		backLabel: Schema.optional(Schema.String),
		/** Shown under the header while it sticks, such as that a server manages the content. */
		warning: Schema.optional(Schema.String),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({ stuck: Schema.Boolean }),
	message: Message,
	events: BrowseHeaderEvents,
	reads: { intl: I18n },
	queries: {
		settings: { query: WatchClientSettings, args: () => ({}) },
		servers: {
			query: CoreServers,
			args: ({ props: { coreId } }) => (coreId === undefined ? undefined : { coreId }),
		},
		project: {
			query: GetProject,
			args: ({ props, queries }) => {
				const upstream = serverOf(queries.servers, props.instance.id)?.upstream
				return upstream ? { id: upstream.projectId } : undefined
			},
		},
	},
})
	.make({
		init: () => ({ stuck: false }),
		update: {
			Stuck: ($, { stuck }) => $.evolve({ stuck }),
			ClickedBack: ($) => $.emit(BrowseHeaderEvents.Back()),
			ClickedCopyAddress: ($, { address }) =>
				$.run(CopyText.make({ text: address }).pipe(Command.map(() => Message.CopiedAddress()))),
			CopiedAddress: ($) => $.send(Notifications, copiedAddress($.reads.intl)),
		},
		view: (h, { stuck }) => {
			const intl = h.reads.intl
			const { instance, coreId, from, addingServer, glides, warning } = h.props
			const server = serverOf(h.queries.servers, instance.id)
			const showPlayTime =
				AsyncResult.isSuccess(h.queries.settings) && h.queries.settings.value.showPlayTime
			const back =
				h.props.backLabel ??
				intl.formatMessage(
					from === 'onboarding'
						? messages.backToSetup
						: from === 'reset-server'
							? messages.cancelReset
							: coreId === undefined
								? messages.backToInstance
								: messages.backToServer,
				)
			const header = PageHeader(h, {
				title: instance.name,
				divider: false,
				bottomPadding: false,
				rowClass: 'md:items-center',
				leading: [
					h.div.class('contents').children(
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
						coreId === undefined &&
							InstanceIcon(h, {
								key: 'icon',
								props: {
									instanceId: instance.id,
									name: instance.name,
									iconPath: instance.iconPath,
									size: '64px',
								},
							}),
						coreId !== undefined &&
							ServerIcon(h, {
								key: 'icon',
								props: {
									coreId,
									coreName: coreId,
									serverId: instance.id,
									icon: server?.icon ?? null,
									size: 'header',
								},
							}),
					),
				],
				badges: coreId === undefined ? [instanceBadge(h, intl, instance)] : [],
				metadata: [
					PageHeaderMetadata(h).children(
						coreId === undefined && loaderItem(h, intl, instance),
						coreId === undefined && playedItems(h, intl, instance, { showPlayTime }),
						...(coreId === undefined || server === undefined
							? []
							: serverFacts(h, {
									intl,
									coreId,
									server,
									project: AsyncResult.getOrElse(h.queries.project, () => null),
									onCopy: (address) => Message.ClickedCopyAddress({ address }),
								})),
						PageHeaderMetadataItem(h, {
							key: 'heading',
							children: [
								intl.formatMessage(
									addingServer
										? messages.addingServer
										: from === 'reset-server'
											? messages.afterReset
											: commonMessages.installingContentLabel,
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
					warning !== undefined &&
						h.div
							.key('warning')
							.class('mb-1 mt-4')
							.children(Admonition(h, { type: 'warning', body: warning })),
					h.div.class(
						'mt-4 h-px bg-surface-4 transition-[margin] duration-200 ease-out motion-reduce:transition-none',
						stuck && '-mx-6',
					),
				)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				WatchClientSettings.layer,
				CoreServers.layer,
				GetProject.layer,
				CopyText.layer,
			),
		),
	)
