import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { defineMessages } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'
import { Admonition } from '../base/Admonition.ts'
import { Button } from '../base/buttons/Button.ts'
import { Checkbox } from '../base/Checkbox.ts'
import { Table } from '../base/Table.ts'
import { NewModal } from './NewModal.ts'

const messages = defineMessages({
	header: { id: 'unknown-file-warning-modal.header', defaultMessage: 'Confirm installation' },
	modpackWarningTitle: {
		id: 'unknown-file-warning-modal.modpack-warning-title',
		defaultMessage: 'Unknown files warning',
	},
	modWarningTitle: {
		id: 'unknown-file-warning-modal.mod-warning-title',
		defaultMessage: 'Unknown file warning',
	},
	modpackWarningBody: {
		id: 'unknown-file-warning-modal.modpack-warning-body',
		defaultMessage:
			' contains files that aren’t published on Modrinth. We strongly recommend only installing files from sources you trust.',
	},
	modWarningBody: {
		id: 'unknown-file-warning-modal.mod-warning-body',
		defaultMessage:
			' isn’t published on Modrinth. We strongly recommend only installing files from sources you trust.',
	},
	reviewedFiles: {
		id: 'unknown-file-warning-modal.reviewed-files',
		defaultMessage: "Files that aren't published to Modrinth aren't reviewed.",
	},
	unrecognizedFiles: {
		id: 'unknown-file-warning-modal.unrecognized-files',
		defaultMessage: 'Unrecognized files',
	},
	malwareWarning: {
		id: 'unknown-file-warning-modal.malware-warning',
		defaultMessage:
			'Malware is often distributed through mod files by sharing them on platforms like Discord.',
	},
	dontShowAgain: {
		id: 'unknown-file-warning-modal.dont-show-again',
		defaultMessage: 'Don’t show this warning again',
	},
	installAnyway: {
		id: 'unknown-file-warning-modal.install-anyway',
		defaultMessage: 'Install anyway',
	},
	dontInstall: { id: 'unknown-file-warning-modal.dont-install', defaultMessage: 'Don’t install' },
})

const Message = UiSchema.TaggedEnum({
	Toggled: { value: Schema.Boolean },
	ClickedInstall: {},
	ClickedCancel: {},
	Hid: {},
})

export const UnknownFileWarningModalEvents = UiSchema.TaggedEnum({
	/** The user chose to install anyway, and whether to stop warning about mods. */
	Continue: { dontShowAgain: Schema.Boolean },
	/** It closed: installed, cancelled or dismissed. The parent sets `open` false. */
	Hide: {},
})

/**
 * Asks before installing a file Modrinth doesn't know, or a modpack that downloads files from
 * elsewhere, which it lists. The parent owns `open`.
 */
// PORT: the sandbox offer (`offerSandbox`, UnknownFileSandboxNotice) comes with the sandbox feature.
export const UnknownFileWarningModal = Html.component({
	name: 'UnknownFileWarningModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		mode: Schema.Literals(['modpack', 'mod']),
		fileName: Schema.String,
		externalFiles: Schema.Array(Schema.String),
	}),
	model: Schema.Struct({ dontShowAgain: Schema.Boolean }),
	message: Message,
	events: UnknownFileWarningModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ dontShowAgain: false }),
	update: ($, message) =>
		Message.match(message, {
			Toggled: ({ value }) => $.evolve({ dontShowAgain: value }),
			ClickedInstall: () =>
				$.evolve({ dontShowAgain: false })
					.emit(UnknownFileWarningModalEvents.Continue({ dontShowAgain: $.model.dontShowAgain }))
					.emit(UnknownFileWarningModalEvents.Hide()),
			ClickedCancel: () =>
				$.evolve({ dontShowAgain: false }).emit(UnknownFileWarningModalEvents.Hide()),
			Hid: () => $.evolve({ dontShowAgain: false }).emit(UnknownFileWarningModalEvents.Hide()),
		}),
	view: (h, model) => {
		const { formatMessage } = h.reads.intl
		const { open, mode, fileName, externalFiles } = h.props
		const modpack = mode === 'modpack'
		return NewModal(h, {
			props: { open, header: formatMessage(messages.header), maxWidth: '544px', width: '544px' },
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col items-end gap-6').children(
					Admonition(h, {
						type: 'warning',
						header: formatMessage(
							modpack ? messages.modpackWarningTitle : messages.modWarningTitle,
						),
						children: [
							h.span.class('font-medium text-contrast').children(fileName),
							formatMessage(modpack ? messages.modpackWarningBody : messages.modWarningBody),
						],
					}).class('w-full'),
					h.p
						.class('m-0 w-full leading-6 text-primary')
						.children(formatMessage(messages.reviewedFiles)),
					modpack &&
						externalFiles.length > 0 &&
						h.div.class('max-h-[242px] w-full overflow-y-auto rounded-2xl shadow-sm').children(
							Table(h, {
								columns: [
									{
										key: 'name',
										label: formatMessage(messages.unrecognizedFiles),
										cellClass: '!h-12',
									},
								],
								data: externalFiles.map((name, index) => ({ id: `${index}-${name}`, name })),
								virtualized: true,
								virtualRowHeight: 48,
							}),
						),
					h.p
						.class('m-0 w-full font-medium leading-6 text-orange')
						.children(formatMessage(messages.malwareWarning)),
					!modpack &&
						h.div.class('w-full').children(
							Checkbox(h, {
								value: model.dontShowAgain,
								onInput: (value) => Message.Toggled({ value }),
								label: formatMessage(messages.dontShowAgain),
							}),
						),
					h.div.class('flex items-center gap-2').children(
						Button(h, { type: 'quiet', color: 'orange', nativeType: 'button' })
							.on('click', Message.ClickedInstall())
							.children(formatMessage(messages.installAnyway)),
						Button(h, { type: 'colored', color: 'brand', nativeType: 'button' })
							.on('click', Message.ClickedCancel())
							.children(
								BanIcon(h).attr('aria-hidden', 'true'),
								` ${formatMessage(messages.dontInstall)}`,
							),
					),
				),
			},
		})
	},
})
