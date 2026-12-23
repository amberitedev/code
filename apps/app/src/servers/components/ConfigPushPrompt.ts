import { PublishPreview, ShareInstalledOnce } from '@amberite/client-runtime/queries/sharing'
import { Server } from '@amberite/contracts/core'
import { SERVER_SHARE_FOLDER, SHAREABLE_CONFIG_EXTENSIONS } from '@amberite/contracts/rules'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { getFileExtension } from '@amberite/ui/utils/file-extensions'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { PublishServer } from '../../sharing/components/PublishModal.ts'

const messages = defineMessages({
	header: {
		id: 'servers.files.config-push.header',
		defaultMessage: 'Push config to players?',
	},
	admonitionHeader: {
		id: 'servers.files.config-push.admonition-header',
		defaultMessage: 'Share this config with players',
	},
	admonitionBody: {
		id: 'servers.files.config-push.admonition-body',
		defaultMessage:
			'You edited {path}. Push an update so players get this change next time they play.',
	},
	restart: {
		id: 'servers.files.config-push.restart-body',
		defaultMessage:
			'Pushing an update will restart your server, and players who are online will be disconnected.',
	},
	otherChanges: {
		id: 'servers.files.config-push.other-changes-body',
		defaultMessage: 'Your other unshared content changes will be included too.',
	},
	later: { id: 'servers.files.config-push.later', defaultMessage: 'Later' },
	pushUpdate: { id: 'servers.files.config-push.push', defaultMessage: 'Push update' },
	failed: { id: 'servers.files.config-push.failed', defaultMessage: 'Could not push the update' },
})

/** Whether a server's share can carry the file at `path`. */
export const isShareableConfig = (path: string) => {
	const [folder, ...entries] = path.split('/').filter((part) => part !== '')
	const name = entries.at(-1)
	return (
		folder === SERVER_SHARE_FOLDER &&
		name !== undefined &&
		SHAREABLE_CONFIG_EXTENSIONS.includes(getFileExtension(name).toLowerCase()) &&
		entries.every((entry) => !entry.startsWith('.') && !/[\\:]/.test(entry) && !/[. ]$/.test(entry))
	)
}

const Message = UiSchema.TaggedEnum({
	ClickedPush: { path: Schema.String },
	ClickedLater: { path: Schema.String },
	Pushed: {},
	FailedPush: { reason: Schema.String },
})

const ConfigPushPromptEvents = UiSchema.TaggedEnum({ Closed: {} })

/**
 * Asks to push a config file just saved on a server whose own share its players installed. A file
 * put off is not asked about again while the tab stays open. `Closed` once the user has answered.
 */
export const ConfigPushPrompt = Html.component({
	name: 'ConfigPushPrompt',
	props: Schema.Struct({
		coreId: Schema.String,
		server: Server,
		isOwner: Schema.Boolean,
		/** The file just saved. */
		wrote: Schema.NullOr(Schema.String),
	}),
	model: Schema.Struct({ putOff: Schema.Array(Schema.String) }),
	message: Message,
	events: ConfigPushPromptEvents,
	reads: { intl: I18n },
	queries: {
		installedOnce: {
			query: ShareInstalledOnce,
			args: ({ props: { server, isOwner } }) =>
				isOwner && server.linkedInstance === null && server.sharedInstanceId !== null
					? { sharedInstanceId: server.sharedInstanceId }
					: undefined,
		},
		preview: {
			query: PublishPreview,
			args: ({ props, queries }) =>
				AsyncResult.isSuccess(queries.installedOnce) && queries.installedOnce.value
					? {
							where: { _tag: 'Core' as const, coreId: props.coreId, name: '' },
							instanceId: props.server.serverId,
						}
					: undefined,
		},
	},
})
	.make({
		init: () => ({ putOff: [] }),
		update: {
			ClickedPush: ($, { path }) => {
				const { coreId, server } = $.props
				return $.run(
					PublishServer.make({
						coreId,
						serverId: server.serverId,
						filePaths: [path],
						removedPaths: [],
						restart: server.power === 'running',
					}).pipe(
						Command.map((done) =>
							done._tag === 'FailedPush'
								? Message.FailedPush({ reason: done.reason })
								: Message.Pushed(),
						),
					),
				)
			},
			ClickedLater: ($, { path }) =>
				$.evolve({ putOff: [...$.model.putOff, path] }).emit(ConfigPushPromptEvents.Closed()),
			Pushed: ($) => $.emit(ConfigPushPromptEvents.Closed()),
			FailedPush: ($, { reason }) =>
				$.emit(ConfigPushPromptEvents.Closed()).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.failed),
							text: reason,
							type: 'error',
						},
					}),
				),
		},
		view: (h, { putOff }) => {
			const t = h.reads.intl.formatMessage
			const { server, wrote } = h.props
			const path = wrote ?? ''
			const pushing = h.isRunning(PublishServer)
			const others =
				AsyncResult.isSuccess(h.queries.preview) && (h.queries.preview.value?.diffs.length ?? 0) > 0
			const running = server.power === 'running'
			const later = Message.ClickedLater({ path })
			return NewModal(h, {
				key: 'config-push',
				props: {
					open:
						isShareableConfig(path) &&
						!putOff.includes(path) &&
						AsyncResult.isSuccess(h.queries.installedOnce) &&
						h.queries.installedOnce.value,
					header: t(messages.header),
					maxWidth: '500px',
					hasActions: true,
				},
				onEmit: { Hide: () => later, AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex flex-col gap-6').children(
						Admonition(h, {
							type: 'info',
							header: t(messages.admonitionHeader),
							body: t(messages.admonitionBody, { path }),
						}).class('shadow-none'),
						(running || others) &&
							h.p
								.class('m-0 text-primary')
								.children(
									[running && t(messages.restart), others && t(messages.otherChanges)]
										.filter((text) => text !== false)
										.join(' '),
								),
					),
					actions: h.div
						.class('flex justify-end gap-2')
						.children(
							Button(h, { type: 'outlined' })
								.on('click', later)
								.children(XIcon(h).attr('aria-hidden', 'true'), t(messages.later)),
							Button(h, { type: 'colored', color: 'blue', disabled: pushing })
								.on('click', Message.ClickedPush({ path }))
								.children(UploadIcon(h).attr('aria-hidden', 'true'), t(messages.pushUpdate)),
						),
				},
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(ShareInstalledOnce.layer, PublishPreview.layer, PublishServer.layer),
		),
	)
