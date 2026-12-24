import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ArchiveInput } from '@amberite/ui/components/flows/creation-flow-modal/ArchiveInput'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import RotateCounterClockwiseIcon from '@modrinth/assets/icons/rotate-counter-clockwise.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { UploadPackFile } from '../setUpServer.ts'
import { UploadingPack } from './setup/UploadingPack.ts'

const messages = defineMessages({
	fileLabel: { id: 'servers.modpack-upload.file-label', defaultMessage: '.mrpack file' },
	changeFailed: {
		id: 'hosting.loader.failed-to-change-version',
		defaultMessage: 'Failed to change modpack version',
	},
	reinstallFailed: {
		id: 'hosting.loader.failed-to-reinstall',
		defaultMessage: 'Failed to reinstall modpack',
	},
})

const Message = UiSchema.TaggedEnum({
	Opened: {},
	ChangedFile: { file: Schema.NullOr(Schema.instanceOf(File)) },
	ClickedConfirm: { file: Schema.instanceOf(File) },
	Uploaded: {},
	Failed: { reason: Schema.String },
	RequestedClose: {},
})

const ServerModpackUploadModalEvents = UiSchema.TaggedEnum({
	/** The Core has the file and installs it. Sent just before `Closed`. */
	Uploaded: {},
	/** It closed. The parent sets `open` null. */
	Closed: {},
})

/**
 * Asks for the `.mrpack` of a server's modpack: another version to change to, or the same one to
 * reinstall, since a Core keeps no copy of what was uploaded. Open unless `open` is null.
 */
export const ServerModpackUploadModal = Html.component({
	name: 'ServerModpackUploadModal',
	props: Schema.Struct({
		open: Schema.NullOr(Schema.Literals(['change', 'reinstall'])),
		coreId: Schema.String,
		serverId: Schema.String,
	}),
	model: Schema.Struct({ file: Schema.NullOr(Schema.instanceOf(File)) }),
	message: Message,
	events: ServerModpackUploadModalEvents,
	reads: { intl: I18n },
})
	.make({
		init: () => ({ file: null }),
		subscriptions: ({ props }) => [
			Subscription.make('open', props.open, (open) =>
				open === null ? Stream.empty : Stream.make(Message.Opened()),
			),
		],
		update: {
			Opened: ($) => $.set({ file: null }),
			ChangedFile: ($, { file }) => $.set({ file }),
			ClickedConfirm: ($, { file }) => {
				const { coreId, serverId } = $.props
				return $.run(
					UploadPackFile.make({ coreId, serverId, file }).pipe(
						Command.match({
							onSuccess: () => Message.Uploaded(),
							onFailure: ({ reason }) => Message.Failed({ reason }),
						}),
					),
				)
			},
			Uploaded: ($) =>
				$.emit(ServerModpackUploadModalEvents.Uploaded()).emit(
					ServerModpackUploadModalEvents.Closed(),
				),
			Failed: ($, { reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							type: 'error',
							title: $.reads.intl.formatMessage(
								$.props.open === 'reinstall' ? messages.reinstallFailed : messages.changeFailed,
							),
							text: reason,
						},
					}),
				),
			RequestedClose: ($) => $.emit(ServerModpackUploadModalEvents.Closed()),
		},
		view: (h, { file }) => {
			const { intl } = h.reads
			const t = intl.formatMessage
			const { open } = h.props
			const uploading = h.isRunning(UploadPackFile)
			const reinstall = open === 'reinstall'
			const label = t(
				reinstall ? commonMessages.reinstallModpackButton : commonMessages.changeVersionButton,
			)
			return NewModal(h, {
				props: { open: open !== null, header: label, disableClose: uploading },
				onEmit: { Hide: () => Message.RequestedClose(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex w-[496px] max-w-full flex-col gap-6').children(
						h.div.class('flex flex-col gap-2').children(
							h.span.class('font-semibold text-contrast').children(t(messages.fileLabel)),
							ArchiveInput(h, {
								intl,
								filename: file?.name ?? null,
								accept: ['.mrpack'],
								disabled: uploading,
								onChange: (changed) => Message.ChangedFile({ file: changed }),
							}),
						),
						uploading && UploadingPack(h, { intl }),
						h.div.class('flex flex-wrap items-center justify-end gap-2').children(
							Button(h, { type: 'outlined', size: 'lg', disabled: uploading })
								.on('click', Message.RequestedClose())
								.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
							Button(h, {
								type: 'colored',
								color: 'brand',
								size: 'lg',
								disabled: file === null || uploading,
							})
								.on('click', () => (file === null ? undefined : Message.ClickedConfirm({ file })))
								.children(
									(reinstall ? RotateCounterClockwiseIcon(h) : ArrowLeftRightIcon(h)).attr(
										'aria-hidden',
										'true',
									),
									label,
								),
						),
					),
				},
			})
		},
	})
	.pipe(Component.provide(UploadPackFile.layer))
