import { Engine } from '@amberite/client-runtime/engine'
import { ContentListFormat } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { SplitButton } from '@amberite/ui/components/base/buttons/SplitButton'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { SettingsFieldRow } from '@amberite/ui/layouts/shared/settings/SettingsRows'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import CodeIcon from '@modrinth/assets/icons/code.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import FileIcon from '@modrinth/assets/icons/file.svg?view'
import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import TextCursorInputIcon from '@modrinth/assets/icons/text-cursor-input.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { HttpClient } from 'effect/http'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import {
	DebugExports,
	ExportedInstance,
	isExporting,
	RequestedDebugExport,
} from './debug-exports.ts'
import { troubleshootingMessages } from './messages.ts'
import { copyAsPaste } from './paste.ts'

const messages = defineMessages({
	contentListTitle: {
		id: 'instance.settings.tabs.troubleshooting.content-list.title',
		defaultMessage: 'Content list',
	},
	contentListDescription: {
		id: 'instance.settings.tabs.troubleshooting.content-list.description',
		defaultMessage:
			'Copy a link listing everything installed in this instance, handy when asking for help.',
	},
	copyContentList: {
		id: 'instance.settings.tabs.troubleshooting.content-list.copy',
		defaultMessage: 'Copy content list',
	},
	moreCopyOptions: {
		id: 'instance.settings.tabs.troubleshooting.content-list.more-options',
		defaultMessage: 'More list formats',
	},
	projectNames: {
		id: 'instance.settings.tabs.troubleshooting.content-list.project-names',
		defaultMessage: 'Project names',
	},
	fileNames: {
		id: 'instance.settings.tabs.troubleshooting.content-list.file-names',
		defaultMessage: 'File names',
	},
	projectLinks: {
		id: 'instance.settings.tabs.troubleshooting.content-list.project-links',
		defaultMessage: 'Project links',
	},
	markdownLinks: {
		id: 'instance.settings.tabs.troubleshooting.content-list.markdown-links',
		defaultMessage: 'Markdown links',
	},
	linkCopiedTitle: {
		id: 'instance.settings.tabs.troubleshooting.content-list.link-copied.title',
		defaultMessage: 'Content list link copied',
	},
	textCopiedTitle: {
		id: 'instance.settings.tabs.troubleshooting.content-list.text-copied.title',
		defaultMessage: 'Content list copied',
	},
	textCopiedText: {
		id: 'instance.settings.tabs.troubleshooting.content-list.text-copied.text',
		defaultMessage: "Couldn't create a link, so the list was copied as text instead.",
	},
	debugInfoDescription: {
		id: 'instance.settings.tabs.troubleshooting.debug-info.description',
		defaultMessage: "Export this instance's logs and diagnostic data to a ZIP file to share.",
	},
})

/** Copies a link to the instance's content list and answers it, or null when it copied the list itself. */
class CopyContentList extends Command.Service<CopyContentList>()(
	'troubleshooting/CopyContentList',
	{
		args: { instanceId: Schema.String, format: ContentListFormat },
		success: Schema.NullOr(Schema.String),
		error: Schema.String,
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const http = yield* HttpClient.HttpClient
			return Effect.fn('CopyContentList')(
				function* (args) {
					const list = yield* engine.GetContentList(args)
					return yield* copyAsPaste(list).pipe(Effect.provideService(HttpClient.HttpClient, http))
				},
				Effect.catchCause((cause) => Effect.fail(causeMessage(cause))),
			)
		}),
	)
}

const Message = UiSchema.TaggedEnum({
	ClickedCopy: { format: ContentListFormat },
	ToggledFormats: { open: Schema.Boolean },
	Copied: { url: Schema.NullOr(Schema.String) },
	CopyFailed: { reason: Schema.String },
	ForgotCopy: {},
	ClickedExport: {},
})

/** The instance settings' Troubleshooting tab: its content list to copy, and its debug info to export. */
const InstanceTroubleshootingNoDeps = Html.component({
	name: 'InstanceTroubleshooting',
	props: Schema.Struct({ instance: ExportedInstance }),
	model: Schema.Struct({
		formats: Schema.Boolean,
		/** Counts the copies, so each one shows its check for the full time. */
		copies: Schema.Number,
		copied: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n, exports: DebugExports },
}).make({
	init: () => ({ formats: false, copies: 0, copied: false }),
	subscriptions: ({ model }) => [
		model.copied &&
			Subscription.make('copied', model.copies, () =>
				Stream.fromEffect(Effect.as(Effect.sleep('1500 millis'), Message.ForgotCopy())),
			),
	],
	update: {
		ToggledFormats: ($, { open }) => $.evolve({ formats: open }),
		ClickedCopy: ($, { format }) =>
			$.evolve({ formats: false }).run(
				CopyContentList.make({ instanceId: $.props.instance.id, format }).pipe(
					Command.match({
						onSuccess: (url) => Message.Copied({ url }),
						onFailure: (reason) => Message.CopyFailed({ reason }),
					}),
				),
			),
		Copied: ($, { url }) =>
			$.evolve({ copied: true, copies: $.model.copies + 1 }).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(
							url === null ? messages.textCopiedTitle : messages.linkCopiedTitle,
						),
						text: url ?? $.reads.intl.formatMessage(messages.textCopiedText),
						...(url !== null && { copyText: url }),
						type: 'success',
					},
				}),
			),
		CopyFailed: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
		ForgotCopy: ($) => $.evolve({ copied: false }),
		ClickedExport: ($) =>
			$.send(DebugExports, RequestedDebugExport({ instance: $.props.instance })),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const copying = h.isRunning(CopyContentList)
		const exporting = isExporting(h.reads.exports, h.props.instance.id)
		const formats = [
			{ format: 'names', label: messages.projectNames, icon: TextCursorInputIcon },
			{ format: 'fileNames', label: messages.fileNames, icon: FileIcon },
			{ format: 'urls', label: messages.projectLinks, icon: LinkIcon },
			{ format: 'markdown', label: messages.markdownLinks, icon: CodeIcon },
		] as const
		return h.div.class('flex flex-col gap-6').children(
			SettingsFieldRow(h, {
				title: t(messages.contentListTitle),
				description: t(messages.contentListDescription),
				muted: true,
				control: h.div.class('w-fit').children(
					SplitButton(h, {
						key: 'copy-content-list',
						disabled: copying,
						menuLabel: t(messages.moreCopyOptions),
						open: model.formats,
						onOpenChange: (open) => Message.ToggledFormats({ open }),
						options: formats.map(({ format, label, icon }) => ({
							id: format,
							label: t(label),
							icon,
							onPick: Message.ClickedCopy({ format }),
						})),
						primary: Button(h, { disabled: copying })
							.on('click', Message.ClickedCopy({ format: 'detailed' }))
							.children(
								(model.copied && !copying ? CheckIcon(h) : CopyIcon(h)).attr('aria-hidden', 'true'),
								t(messages.copyContentList),
							),
					}),
				),
			}),
			SettingsFieldRow(h, {
				title: t(troubleshootingMessages.debugInfoTitle),
				description: t(messages.debugInfoDescription),
				muted: true,
				control: Button(h, { disabled: exporting })
					.class('w-fit')
					.on('click', Message.ClickedExport())
					.children(
						DownloadIcon(h).attr('aria-hidden', 'true'),
						t(troubleshootingMessages.exportDebugInfo),
					),
			}),
		)
	},
})

export const InstanceTroubleshooting = InstanceTroubleshootingNoDeps.pipe(
	Component.provide(CopyContentList.layer),
)
