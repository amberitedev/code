import { WatchInstance } from '@amberite/client-runtime/queries/sharing'
import { PackLocation } from '@amberite/contracts/engine'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { formatDateTime } from '@amberite/ui/composables/format-date-time'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { ContentDiffModal } from '@amberite/ui/layouts/shared/installation-settings/components/ContentDiffModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Layer from 'effect/Layer'
import { AsyncResult } from 'effect/reactivity'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SandboxOffered } from '../../sharing/components/JoinShare.ts'
import { ServerPackChanges, UpdateServerPack } from '../serverPack.ts'

const messages = defineMessages({
	header: { id: 'app.modal.update-to-play.header', defaultMessage: 'Update to play' },
	updateRequired: {
		id: 'app.modal.update-to-play.update-required',
		defaultMessage: 'Update required',
	},
	description: {
		id: 'app.modal.update-to-play.update-required-description',
		defaultMessage:
			'An update is required to play <name>{name}</name>. Please update to the latest version to launch the game.',
	},
	removed: { id: 'app.modal.update-to-play.removed', defaultMessage: 'Removed' },
	externalWarning: {
		id: 'app.modal.update-to-play.server-modpack-unknown-files-description',
		defaultMessage:
			'This server modpack update contains files that aren’t published on Modrinth. We strongly recommend only installing files from sources you trust.',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedUpdate: { sandbox: Schema.Boolean },
	Cancelled: {},
	Updated: {},
	Failed: { reason: Schema.String },
})
type Message = typeof Message.Type

const UpdateServerPackModalEvents = UiSchema.TaggedEnum({
	/** The instance has the server's version now. `Closed` follows. */
	Updated: {},
	Closed: {},
})

/**
 * Asks before moving an instance to the modpack version its server runs now, which it needs to
 * join. It closes at the click and updates on while mounted; the parent drops it on `Closed`.
 */
const UpdateServerPackModalNoDeps = Html.component({
	name: 'UpdateServerPackModal',
	props: Schema.Struct({
		instanceId: Schema.String,
		/** The modpack version the instance has. */
		from: Schema.String,
		to: PackLocation.cases.FromVersionId,
	}),
	model: Schema.Struct({ asking: Schema.Boolean }),
	message: Message,
	events: UpdateServerPackModalEvents,
	reads: { intl: I18n },
	queries: {
		instance: { query: WatchInstance, args: ({ props }) => ({ instanceId: props.instanceId }) },
		changes: {
			query: ServerPackChanges,
			args: ({ props }) => ({ from: props.from, to: props.to.versionId }),
		},
		sandbox: {
			query: SandboxOffered,
			args: ({ queries: { instance } }) =>
				AsyncResult.isSuccess(instance) && instance.value !== null
					? { mode: instance.value.sandbox.mode }
					: undefined,
		},
	},
}).make({
	init: () => ({ asking: true }),
	update: {
		ClickedUpdate: ($, { sandbox }) =>
			$.evolve({ asking: false }).run(
				UpdateServerPack.make({
					instanceId: $.props.instanceId,
					location: $.props.to,
					sandbox,
				}).pipe(
					Command.match({
						onSuccess: () => Message.Updated(),
						onFailure: ({ reason }) => Message.Failed({ reason }),
					}),
				),
			),
		// Closing hides the modal too, which says so once more.
		Cancelled: ($) =>
			$.model.asking
				? $.evolve({ asking: false }).emit(UpdateServerPackModalEvents.Closed())
				: $.model,
		Updated: ($) =>
			$.emit(UpdateServerPackModalEvents.Updated(), UpdateServerPackModalEvents.Closed()),
		Failed: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			).emit(UpdateServerPackModalEvents.Closed()),
	},
	view: (h, { asking }) => {
		const { intl } = h.reads
		const t = intl.formatMessage
		const { changes, sandbox } = h.queries
		return h.div.class('contents').children(
			ContentDiffModal<Message>(h, {
				intl,
				open: asking,
				header: t(messages.header),
				admonitionHeader: t(messages.updateRequired),
				description: IntlFormatted(h, {
					intl,
					messageId: messages.description,
					values: { name: h.props.to.title },
					tags: { name: (chunks) => h.span.class('font-medium').children(...chunks) },
				}),
				diffs: AsyncResult.isSuccess(changes) ? changes.value.items : [],
				versionDate:
					AsyncResult.isSuccess(changes) && changes.value.published !== null
						? formatDateTime(intl, DateTime.toEpochMillis(changes.value.published), {
								dateStyle: 'long',
							})
						: undefined,
				confirmLabel: t(commonMessages.updateButton),
				confirmIcon: DownloadIcon,
				removedLabel: t(messages.removed),
				externalWarningDescription: t(messages.externalWarning),
				offerSandbox: AsyncResult.isSuccess(sandbox) && sandbox.value,
				onConfirm: Message.ClickedUpdate({ sandbox: false }),
				onSandbox: Message.ClickedUpdate({ sandbox: true }),
				onCancel: Message.Cancelled(),
			}),
		)
	},
})

export const UpdateServerPackModal = UpdateServerPackModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchInstance.layer,
			ServerPackChanges.layer,
			UpdateServerPack.layer,
			SandboxOffered.layer,
		),
	),
)
