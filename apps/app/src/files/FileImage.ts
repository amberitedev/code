import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import ZoomInIcon from '@modrinth/assets/icons/zoom-in.svg?view'
import ZoomOutIcon from '@modrinth/assets/icons/zoom-out.svg?view'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const messages = defineMessages({
	viewedImageAlt: { id: 'files.image_viewer.viewed_image_alt', defaultMessage: 'Viewed image' },
	zoomIn: { id: 'files.image_viewer.zoom_in', defaultMessage: 'Zoom in' },
	zoomOut: { id: 'files.image_viewer.zoom_out', defaultMessage: 'Zoom out' },
	resetZoom: { id: 'files.image_viewer.reset_zoom', defaultMessage: 'Reset zoom' },
	imageTooLarge: {
		id: 'files.image_viewer.image_too_large',
		defaultMessage: 'Image too large to view (max {maxDimension}x{maxDimension} pixels)',
	},
	loadFailed: {
		id: 'files.image_viewer.load_failed',
		defaultMessage: 'Failed to load image',
	},
})

const MAX_IMAGE_DIMENSION = 4096

const Loaded = Schema.Literals(['ready', 'tooLarge', 'failed'])

/** Draws the blob in the image, and tells how that went. */
const ShowBlob = Mount.makeStream(
	'ShowBlob',
	{ args: { blob: Schema.instanceOf(Blob) } },
	(image: HTMLImageElement, { blob }) =>
		Stream.callback<typeof Loaded.Type>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					const url = URL.createObjectURL(blob)
					image.onload = () =>
						Queue.offerUnsafe(
							queue,
							Math.max(image.naturalWidth, image.naturalHeight) > MAX_IMAGE_DIMENSION
								? 'tooLarge'
								: 'ready',
						)
					image.onerror = () => Queue.offerUnsafe(queue, 'failed')
					image.src = url
					return url
				}),
				(url) => Effect.sync(() => URL.revokeObjectURL(url)),
			),
		),
)

const Message = UiSchema.TaggedEnum({
	Settled: { loaded: Loaded },
	ClickedImage: {},
	Zoomed: { by: Schema.Number },
	Reset: {},
})

/** An image file, with zooming. */
export const FileImage = Html.component({
	name: 'FileImage',
	props: Schema.Struct({ blob: Schema.instanceOf(Blob) }),
	model: Schema.Struct({ loaded: Schema.NullOr(Loaded), scale: Schema.Number }),
	message: Message,
	reads: { intl: I18n },
	restore: false,
}).make({
	init: () => ({ loaded: null, scale: 1 }),
	update: {
		Settled: ($, { loaded }) => $.evolve({ loaded }),
		ClickedImage: ($) => $.evolve({ scale: $.model.scale > 1 ? 1 : 2 }),
		Zoomed: ($, { by }) => $.evolve({ scale: Math.min(5, Math.max(0.1, $.model.scale * by)) }),
		Reset: ($) => $.evolve({ scale: 1 }),
	},
	view: (h, { loaded, scale }) => {
		const t = h.reads.intl.formatMessage
		const ready = loaded === 'ready'
		const action = (label: string, message: typeof Message.Type) =>
			Button(h, { type: 'quiet' }).attr('aria-label', label).on('click', message)
		return h.div
			.class(
				'relative flex flex-col overflow-hidden rounded-[20px] border border-solid border-surface-4 shadow-sm',
			)
			.children(
				h.div
					.class(
						'relative flex h-[750px] items-center justify-center overflow-hidden rounded-[20px] bg-black',
					)
					.children(
						(loaded === 'failed' || loaded === 'tooLarge') &&
							h.div
								.class('flex flex-col items-center justify-center gap-4')
								.children(
									TriangleAlertIcon(h).class('size-8 text-red').attr('aria-hidden', 'true'),
									h.p
										.class('m-0 text-secondary')
										.children(
											loaded === 'failed'
												? t(messages.loadFailed)
												: t(messages.imageTooLarge, { maxDimension: MAX_IMAGE_DIMENSION }),
										),
								),
						h.img
							.attr('alt', t(messages.viewedImageAlt))
							.class(
								'max-h-full max-w-full rounded-lg object-contain',
								scale > 1 ? 'cursor-zoom-out' : 'cursor-zoom-in',
								!ready && 'hidden',
							)
							.style({ transform: `scale(${scale})`, transition: 'transform 0.2s ease-out' })
							.on('click', Message.ClickedImage())
							.onMount(
								ShowBlob({ blob: h.props.blob }).pipe(
									Mount.map((loaded) => Message.Settled({ loaded })),
								),
							),
						ready &&
							h.div
								.class(
									'absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-2xl bg-surface-3/80 p-1.5 backdrop-blur-sm',
								)
								.children(
									Tooltip(h, {
										key: 'in',
										text: t(messages.zoomIn),
										trigger: action(t(messages.zoomIn), Message.Zoomed({ by: 1.25 })).children(
											ZoomInIcon(h).attr('aria-hidden', 'true'),
										),
									}),
									Tooltip(h, {
										key: 'out',
										text: t(messages.zoomOut),
										trigger: action(t(messages.zoomOut), Message.Zoomed({ by: 0.8 })).children(
											ZoomOutIcon(h).attr('aria-hidden', 'true'),
										),
									}),
									h.div.class('mx-1 h-6 w-px bg-surface-5'),
									Tooltip(h, {
										key: 'reset',
										text: t(messages.resetZoom),
										trigger: action(t(messages.resetZoom), Message.Reset()).children(
											h.span
												.class('px-1 text-sm tabular-nums')
												.children(`${Math.round(scale * 100)}%`),
										),
									}),
								),
					),
			)
	},
})
