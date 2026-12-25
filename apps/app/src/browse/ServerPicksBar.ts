import { AvatarStack } from '@amberite/ui/components/base/AvatarStack'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { FloatingActionBar } from '@amberite/ui/components/base/FloatingActionBar'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'
import { InstallPicks, ServerPicks, ServerPicksLayer, Unpick } from './serverPicks.ts'

const messages = defineMessages({
	installFailed: { id: 'browse.install-failed', defaultMessage: 'Could not install {project}' },
	bar: {
		id: 'browse.selected-projects-floating-bar.aria-label',
		defaultMessage: 'Selected projects',
	},
	count: {
		id: 'browse.selected-projects-floating-bar.selected-count',
		defaultMessage: '{count, plural, one {# project selected} other {# projects selected}}',
	},
	install: {
		id: 'browse.selected-projects-floating-bar.install',
		defaultMessage: 'Install {count, plural, one {# project} other {# projects}}',
	},
	leaveTitle: {
		id: 'browse.selected-projects-leave-modal.header',
		defaultMessage: 'Selected projects not installed yet',
	},
	leaveBody: {
		id: 'browse.selected-projects-leave-modal.admonition-body',
		defaultMessage:
			'You have selected {count, plural, one {# project} other {# projects}} to install. Install them now or go back without installing them.',
	},
	discard: { id: 'browse.selected-projects-leave-modal.discard', defaultMessage: 'Discard' },
})

/** Goes back to the content of the server that Browse was opened for. */
export const backToContent = (id: string) =>
	Router.push(AppRoute, { _tag: 'ServerManageContent', params: { id }, search: {} }).pipe(
		Command.asNoop,
	)

const Message = UiSchema.TaggedEnum({
	ClickedInstall: {},
	InstalledPicks: {},
	PicksFailed: { title: Schema.String, reason: Schema.String },
	ClickedClear: {},
	Unpicked: {},
	ClickedDiscard: {},
	Discarded: {},
	RequestedStay: {},
})

const ServerPicksBarEvents = UiSchema.TaggedEnum({
	ChangedInstalling: { installing: Schema.Boolean },
	/** The user stays on the page. The parent sets `leaving` false. */
	Stayed: {},
})

/**
 * What is picked for a server, with the button that installs it and goes back to the server. While
 * `leaving` it asks what to do with the picks instead.
 */
export const ServerPicksBar = Html.component({
	name: 'ServerPicksBar',
	props: Schema.Struct({
		coreId: Schema.String,
		serverId: Schema.String,
		leaving: Schema.Boolean,
		/** A popup is open over the page. */
		covered: Schema.Boolean,
	}),
	model: Schema.Struct({ installing: Schema.Boolean }),
	restore: false,
	message: Message,
	events: ServerPicksBarEvents,
	reads: { intl: I18n },
	queries: {
		picks: {
			query: ServerPicks,
			args: ({ props: { coreId, serverId } }) => ({ coreId, serverId }),
		},
	},
})
	.make({
		init: () => ({ installing: false }),
		update: {
			ClickedInstall: ($) => {
				const { coreId, serverId, leaving } = $.props
				const started = $.evolve({ installing: true })
					.run(InstallPicks.make({ coreId, serverId }))
					.emit(ServerPicksBarEvents.ChangedInstalling({ installing: true }))
				return leaving ? started.emit(ServerPicksBarEvents.Stayed()) : started
			},
			InstalledPicks: ($) =>
				$.evolve({ installing: false })
					.emit(ServerPicksBarEvents.ChangedInstalling({ installing: false }))
					.run(backToContent($.props.serverId)),
			PicksFailed: ($, { title, reason }) =>
				$.evolve({ installing: false })
					.emit(ServerPicksBarEvents.ChangedInstalling({ installing: false }))
					.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.installFailed, { project: title }),
								text: reason,
								type: 'error',
							},
						}),
					),
			ClickedClear: ($) => {
				const { coreId, serverId } = $.props
				return $.run(
					Unpick.make({ coreId, serverId, projectId: null }).pipe(
						Command.map(() => Message.Unpicked()),
					),
				)
			},
			Unpicked: ($) => $.model,
			ClickedDiscard: ($) => {
				const { coreId, serverId } = $.props
				return $.run(
					Unpick.make({ coreId, serverId, projectId: null }).pipe(
						Command.map(() => Message.Discarded()),
					),
				)
			},
			Discarded: ($) => $.emit(ServerPicksBarEvents.Stayed()).run(backToContent($.props.serverId)),
			RequestedStay: ($) => $.emit(ServerPicksBarEvents.Stayed()),
		},
		view: (h, { installing }) => {
			const { intl } = h.reads
			const t = intl.formatMessage
			const { leaving, covered } = h.props
			const picks = AsyncResult.getOrElse(h.queries.picks, () => [])
			const count = picks.length
			return h.div.class('contents').children(
				count > 0 &&
					!installing &&
					!leaving &&
					!covered &&
					FloatingActionBar(h, {
						intl,
						label: t(messages.bar),
						count,
						countLabel: t(messages.count, { count }),
						prefix: AvatarStack(h, {
							items: picks.map(({ projectId, title, iconUrl }) => ({
								id: projectId,
								name: title,
								iconUrl,
							})),
						}),
						onClear: Message.ClickedClear(),
						actions: [
							Button(h, { type: 'colored', color: 'brand' })
								.on('click', Message.ClickedInstall())
								.children(PlusIcon(h).attr('aria-hidden', 'true'), t(messages.install, { count })),
						],
					}),
				NewModal(h, {
					key: 'leave',
					props: {
						open: leaving,
						header: t(messages.leaveTitle),
						hasActions: true,
						fade: 'warning',
						maxWidth: '560px',
					},
					onEmit: { Hide: () => Message.RequestedStay(), AfterHide: () => undefined },
					slots: {
						body: h.div.children(t(messages.leaveBody, { count })),
						actions: h.div
							.class('flex flex-wrap justify-end gap-2')
							.children(
								Button(h, { type: 'outlined' })
									.on('click', Message.RequestedStay())
									.children(XIcon(h), t(commonMessages.cancelButton)),
								Button(h, { type: 'colored', color: 'red' })
									.on('click', Message.ClickedDiscard())
									.children(TrashIcon(h), t(messages.discard)),
								Button(h, { type: 'colored', color: 'brand' })
									.on('click', Message.ClickedInstall())
									.children(PlusIcon(h), t(commonMessages.installButton)),
							),
					},
				}),
			)
		},
	})
	.pipe(Component.provide(ServerPicksLayer))
