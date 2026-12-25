import ClipboardCopyIcon from '@modrinth/assets/icons/clipboard-copy.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { encode } from 'uqr'

import { defineMessages } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'
import { NotificationChange, Notifications } from '../../providers/notifications.ts'
import { ButtonLink } from '../base/buttons/ButtonLink.ts'
import { IconButton } from '../base/buttons/IconButton.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { NewModal } from './NewModal.ts'

const messages = defineMessages({
	copyQrCode: { id: 'share-modal.copy-qr-code', defaultMessage: 'Copy QR code' },
	copyLink: { id: 'share-modal.copy-link', defaultMessage: 'Copy Link' },
	openInNewTab: { id: 'share-modal.open-in-new-tab', defaultMessage: 'Open in new tab' },
	copied: { id: 'share-modal.copied', defaultMessage: 'Link copied' },
	copiedText: {
		id: 'share-modal.copied-text',
		defaultMessage: 'The link has been copied to your clipboard.',
	},
	copyFailed: { id: 'share-modal.copy-failed', defaultMessage: 'Failed to copy text' },
})

const CELL = 8

const drawQrCode = (canvas: HTMLCanvasElement, url: string) => {
	const { data, size } = encode(url, { border: 3 })
	canvas.width = canvas.height = size * CELL
	const context = canvas.getContext('2d')
	if (context === null) return
	context.fillStyle = '#ffffff'
	context.fillRect(0, 0, canvas.width, canvas.height)
	context.fillStyle = '#000000'
	data.forEach((row, y) =>
		row.forEach((dark, x) => {
			if (dark) context.fillRect(x * CELL, y * CELL, CELL, CELL)
		}),
	)
}

const QrCode = Mount.make(
	'QrCode',
	{ args: { url: Schema.String }, beforeCommit: true },
	(canvas: HTMLCanvasElement, { url }, changes) =>
		Effect.suspend(() => {
			drawQrCode(canvas, url)
			return Stream.runForEach(changes, (next) =>
				Effect.sync(() => drawQrCode(canvas, next.url)),
			).pipe(Effect.as(Component.noop))
		}),
)

const Message = UiSchema.TaggedEnum({
	ClickedCopyLink: {},
	ClickedCopyQrCode: {},
	CopiedLink: {},
	CopiedQrCode: {},
	FailedCopy: { reason: Schema.String },
	Hid: {},
})

const failedCopy = (error: unknown) =>
	Message.FailedCopy({ reason: error instanceof Error ? error.message : String(error) })

const CopyLink = Command.make('modal/CopySharedLink', { args: { url: Schema.String } }, ({ url }) =>
	Effect.tryPromise({ try: () => navigator.clipboard.writeText(url), catch: failedCopy }).pipe(
		Effect.match({ onSuccess: () => Message.CopiedLink(), onFailure: (failed) => failed }),
	),
)

const CopyQrCode = Command.make(
	'modal/CopySharedQrCode',
	{ args: { url: Schema.String } },
	({ url }) =>
		Effect.tryPromise({
			try: () => {
				const canvas = document.createElement('canvas')
				drawQrCode(canvas, url)
				const image = new Promise<Blob>((resolve, reject) => {
					canvas.toBlob((blob) => (blob === null ? reject(new Error('No image')) : resolve(blob)))
				})
				return navigator.clipboard.write([new ClipboardItem({ 'image/png': image })])
			},
			catch: failedCopy,
		}).pipe(
			Effect.match({ onSuccess: () => Message.CopiedQrCode(), onFailure: (failed) => failed }),
		),
)

export const ShareModalEvents = UiSchema.TaggedEnum({
	/** The user closed it. The parent sets `open` false. */
	Hide: {},
})

/** Modrinth's `ShareModal` for a link: its QR code, and buttons to copy and to open it. */
export const ShareModal = Html.component({
	name: 'ShareModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		header: Schema.String,
		/** Kept by the parent while the window closes. */
		url: Schema.String,
	}),
	model: Schema.Null,
	message: Message,
	events: ShareModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		ClickedCopyLink: ($) => $.run(CopyLink.make({ url: $.props.url })),
		ClickedCopyQrCode: ($) => $.run(CopyQrCode.make({ url: $.props.url })),
		CopiedLink: ($) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.copied),
						text: $.reads.intl.formatMessage(messages.copiedText),
						type: 'success',
					},
				}),
			),
		CopiedQrCode: ($) => $.model,
		FailedCopy: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.copyFailed),
						text: reason,
						type: 'error',
					},
				}),
			),
		Hid: ($) => $.emit(ShareModalEvents.Hide()),
	},
	view: (h) => {
		const t = h.reads.intl.formatMessage
		const { open, header, url } = h.props
		return NewModal(h, {
			props: { open, header },
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col items-center gap-2').children(
					h.div.class('flex flex-wrap items-center justify-center gap-4').children(
						h.div.class('group relative shrink-0').children(
							h.canvas
								.class('block size-[100px] rounded-[var(--radius-md)] bg-white')
								.attrs({ role: 'img', 'aria-label': url })
								.onMount(QrCode({ url })),
							Tooltip(h, {
								key: 'copy-qr-code',
								text: t(messages.copyQrCode),
								trigger: IconButton(h, { label: t(messages.copyQrCode) })
									.class(
										'!absolute right-0 top-0 m-2 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100',
									)
									.on('click', Message.ClickedCopyQrCode())
									.children(ClipboardCopyIcon(h).class('size-5').attr('aria-hidden', 'true')),
							}),
						),
						h.div.class('flex w-64 max-w-full flex-col justify-center gap-2').children(
							Tooltip(h, {
								key: 'copy-link',
								text: t(messages.copyLink),
								trigger: h.button
									.attr('type', 'button')
									.class(
										'flex h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border-none bg-button-bg px-3 pr-1.5 text-primary transition-all hover:bg-button-bg-hover hover:brightness-125 active:scale-95',
									)
									.on('click', Message.ClickedCopyLink())
									.children(
										h.span
											.class('min-w-0 truncate text-left font-semibold text-primary')
											.children(url),
										h.div
											.class('grid size-10 shrink-0 place-content-center')
											.children(ClipboardCopyIcon(h).class('size-5').attr('aria-hidden', 'true')),
									),
							}),
							ButtonLink(h, { href: url, target: '_blank' })
								.class('w-full')
								.children(t(messages.openInNewTab), ExternalIcon(h).attr('aria-hidden', 'true')),
						),
					),
				),
			},
		})
	},
})
