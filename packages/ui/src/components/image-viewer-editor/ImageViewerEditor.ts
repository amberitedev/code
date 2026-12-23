import './ImageViewerEditor.css'

import CircleIcon from '@modrinth/assets/icons/circle.svg?view'
import CropIcon from '@modrinth/assets/icons/crop.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import EditIcon from '@modrinth/assets/icons/edit.svg?view'
import EraserIcon from '@modrinth/assets/icons/eraser.svg?view'
import EyeOffIcon from '@modrinth/assets/icons/eye-off.svg?view'
import HighlighterIcon from '@modrinth/assets/icons/highlighter.svg?view'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import MousePointer2Icon from '@modrinth/assets/icons/mouse-pointer-2.svg?view'
import MoveUpRightIcon from '@modrinth/assets/icons/move-up-right.svg?view'
import PencilIcon from '@modrinth/assets/icons/pencil.svg?view'
import RedoIcon from '@modrinth/assets/icons/redo.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import SquareIcon from '@modrinth/assets/icons/square.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import TypeIcon from '@modrinth/assets/icons/type.svg?view'
import UndoIcon from '@modrinth/assets/icons/undo.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import ZoomInIcon from '@modrinth/assets/icons/zoom-in.svg?view'
import ZoomOutIcon from '@modrinth/assets/icons/zoom-out.svg?view'
import * as Schema from 'effect/Schema'
import { Mount, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog, DialogDismissReason, Popover } from 'effect/ui/kit'

import type { VIntl } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { Button } from '../base/buttons/Button.ts'
import { ButtonFrame } from '../base/buttons/ButtonFrame.ts'
import { ButtonGroup } from '../base/buttons/ButtonGroup.ts'
import { IconButton } from '../base/buttons/IconButton.ts'
import { Chips } from '../base/Chips.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { lastInputMethod } from '../modal/NewModal.ts'
import { imageViewerEditorMessages as messages } from './image-viewer-editor-messages.ts'
import {
	EditStage,
	EraserMode,
	initialStageState,
	MAX_VIEW_ZOOM,
	SaveMode,
	StageAction,
	StageEvent,
	StageRequest,
	type StageState,
	StageState as StageStateSchema,
	viewZoomOf,
} from './stage.ts'

const ZOOM_STEP = 1.25

/** An image the viewer shows and edits. */
export const ImageViewerItem = Schema.Struct({
	id: Schema.String,
	src: Schema.String,
	alt: Schema.String,
	title: Schema.optional(Schema.String),
	description: Schema.optional(Schema.String),
	/** The file it shows and edits. Without one, the viewer fetches `src`. */
	path: Schema.optional(Schema.String),
})
export type ImageViewerItem = typeof ImageViewerItem.Type

const Message = UiSchema.TaggedEnum({
	Staged: { event: StageEvent },
	Requested: { action: StageAction },
	ClickedEdit: {},
	ClickedClose: {},
	Navigated: { offset: Schema.Number },
	ClickedCancel: {},
	ClickedSave: { mode: SaveMode },
	ToggledSaveMenu: { open: Schema.Boolean },
	DialogRequestedClose: { reason: DialogDismissReason },
	Closed: {},
})
type Message = typeof Message.Type

export const ImageViewerEditorEvents = UiSchema.TaggedEnum({
	/** Show the item `id` instead. */
	Show: { id: Schema.String },
	/** The user closed the viewer. A parent sets `activeId` null. */
	Hide: {},
	/** The user asked to edit the shown image. A parent sets `editing`. */
	RequestedEdit: {},
	/** Editing ended without a save. A parent clears `editing`. */
	FinishedEditing: {},
	/** Save the edited image: as a copy, or over the original. A parent clears `editing` once saved. */
	Save: { id: Schema.String, png: Schema.Uint8Array, mode: SaveMode },
	Failed: { reason: Schema.String },
})

const toolGroups = [
	[
		{ id: 'select', message: messages.select, icon: MousePointer2Icon, shortcut: 'V' },
		{ id: 'crop', message: messages.crop, icon: CropIcon, shortcut: 'K' },
	],
	[
		{ id: 'pen', message: messages.pen, icon: PencilIcon, shortcut: 'P' },
		{ id: 'highlight', message: messages.highlight, icon: HighlighterIcon, shortcut: 'H' },
		{ id: 'eraser', message: messages.eraser, icon: EraserIcon, shortcut: 'E' },
	],
	[
		{ id: 'arrow', message: messages.arrow, icon: MoveUpRightIcon, shortcut: 'A' },
		{ id: 'rectangle', message: messages.rectangle, icon: SquareIcon, shortcut: 'R' },
		{ id: 'ellipse', message: messages.ellipse, icon: CircleIcon, shortcut: 'O' },
	],
	[
		{ id: 'text', message: messages.text, icon: TypeIcon, shortcut: 'T' },
		{ id: 'censor', message: messages.censor, icon: EyeOffIcon, shortcut: 'C' },
	],
] as const

const barClass =
	'absolute bottom-6 left-1/2 z-10 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-solid border-white/10 bg-surface-3 p-2 shadow-[0_1rem_3rem_rgb(0_0_0_/_32%)]'
const divider = (h: Html.H<Message>, key: string) => h.div.key(key).class('h-6 w-px bg-white/10')

const busyOf = (
	model: { readonly stage: StageState; readonly exporting: boolean; readonly discarding: boolean },
	saving: boolean,
) => saving || model.exporting || model.discarding || !model.stage.loaded || model.stage.loading

/**
 * The full-window image viewer and screenshot editor. The parent owns which item shows
 * (`activeId`) and whether it is being edited (`editing`); the `actions` slot adds the parent's
 * buttons to the viewer's bar.
 */
export const ImageViewerEditor = Html.component({
	name: 'ImageViewerEditor',
	props: Schema.Struct({
		items: Schema.Array(ImageViewerItem),
		activeId: Schema.NullOr(Schema.String),
		editing: Schema.Boolean,
		saving: Schema.Boolean,
		/** False hides the edit button, for images that are only looked at. */
		editable: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({
		stage: StageStateSchema,
		requests: Schema.Array(StageRequest),
		seq: Schema.Number,
		exporting: Schema.Boolean,
		discarding: Schema.Boolean,
		saveMenu: Schema.Boolean,
	}),
	message: Message,
	events: ImageViewerEditorEvents,
	slots: ['actions'],
	reads: { intl: I18n },
}).make({
	init: () => ({
		stage: initialStageState,
		requests: [],
		seq: 0,
		exporting: false,
		discarding: false,
		saveMenu: false,
	}),
	update: ($, message) => {
		const request = (action: StageAction) =>
			$.evolve({
				requests: [...$.model.requests, { seq: $.model.seq, action }],
				seq: $.model.seq + 1,
			})
		const navigate = (offset: number) => {
			const { items, activeId, editing } = $.props
			const index = items.findIndex((item) => item.id === activeId)
			const next = items[(index + offset + items.length) % items.length]
			return editing || items.length < 2 || index < 0 || next === undefined
				? $.model
				: $.emit(ImageViewerEditorEvents.Show({ id: next.id }))
		}
		const cancel = () =>
			busyOf($.model, $.props.saving)
				? $.model
				: request({ _tag: 'Discard' }).evolve({ discarding: true })
		return Message.match(message, {
			Requested: ({ action }) => request(action),
			ClickedEdit: () =>
				$.props.saving ? $.model : $.emit(ImageViewerEditorEvents.RequestedEdit()),
			ClickedClose: () => ($.props.saving ? $.model : $.emit(ImageViewerEditorEvents.Hide())),
			Navigated: ({ offset }) => navigate(offset),
			ClickedCancel: cancel,
			ClickedSave: ({ mode }) =>
				busyOf($.model, $.props.saving)
					? $.evolve({ saveMenu: false })
					: request({ _tag: 'Export', mode }).evolve({ exporting: true, saveMenu: false }),
			ToggledSaveMenu: ({ open }) => $.evolve({ saveMenu: open }),
			DialogRequestedClose: () =>
				$.props.editing || $.props.saving ? $.model : $.emit(ImageViewerEditorEvents.Hide()),
			Closed: () =>
				$.evolve({
					stage: initialStageState,
					requests: [],
					exporting: false,
					discarding: false,
					saveMenu: false,
				}),
			Staged: ({ event }) =>
				StageEvent.match(event, {
					Changed: ({ state }) => $.evolve({ stage: state }),
					Handled: ({ seq }) =>
						$.evolve({ requests: $.model.requests.filter((each) => each.seq > seq) }),
					Exported: ({ mode, png }) => {
						const exported = $.evolve({ exporting: false })
						return $.props.activeId === null
							? exported
							: exported.emit(ImageViewerEditorEvents.Save({ id: $.props.activeId, png, mode }))
					},
					Discarded: () =>
						$.evolve({ discarding: false }).emit(ImageViewerEditorEvents.FinishedEditing()),
					Failed: ({ reason }) =>
						$.evolve({ exporting: false, discarding: false }).emit(
							ImageViewerEditorEvents.Failed({ reason }),
						),
					RequestedClose: () => ($.props.saving ? $.model : $.emit(ImageViewerEditorEvents.Hide())),
					RequestedCancel: cancel,
					Navigated: ({ offset }) => navigate(offset),
				}),
		})
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { items, activeId, editing, saving } = h.props
		const index = items.findIndex((item) => item.id === activeId)
		const active = items[index]
		const { stage } = model
		const viewZoom = viewZoomOf(stage)
		const viewZoomed = viewZoom > 1.001
		return Dialog(h, {
			props: {
				open: active !== undefined,
				disablePointerDismissal: true,
				openMethod: active === undefined ? undefined : lastInputMethod(),
			},
			onEmit: {
				RequestedOpen: () => undefined,
				RequestedClose: ({ reason }) => Message.DialogRequestedClose({ reason }),
				Settled: ({ open }) => (open ? undefined : Message.Closed()),
			},
			view: (dialog) =>
				h.span.class('contents').children(
					dialog.portal(h.div)?.children(
						dialog.viewport(h.div.class('fixed inset-0 z-[110]')).children(
							dialog
								.popup(
									h.div
										.attr('aria-label', active?.title ?? active?.alt)
										.class(
											'absolute inset-0 overflow-hidden bg-black/95 text-white outline-hidden',
										),
								)
								.children(
									active !== undefined &&
										(active.title !== undefined || active.description !== undefined) &&
										h.header
											.key('heading')
											.class(
												'absolute inset-x-6 top-[calc(var(--top-bar-height,3rem)_+_1.5rem)] z-10 min-w-0',
											)
											.children(
												h.div
													.class('viewer-heading-text w-fit min-w-0 max-w-full')
													.children(
														active.title !== undefined &&
															h.h2
																.class(
																	'm-0 max-w-[min(42rem,70vw)] truncate text-base font-semibold leading-snug text-contrast',
																)
																.children(active.title),
														active.description !== undefined &&
															h.p
																.class(
																	'mb-0 mt-1 max-w-[min(42rem,70vw)] truncate text-xs leading-snug text-white',
																)
																.children(active.description),
													),
											),
									active !== undefined &&
										h.div
											.key('stage')
											.class('absolute inset-0')
											.onMount(
												EditStage({
													src: active.src,
													...(active.path === undefined ? {} : { path: active.path }),
													alt: active.alt,
													editing,
													requests: model.requests,
												}).pipe(Mount.map((event) => Message.Staged({ event }))),
											)
											.children(
												h.div
													.attr('data-viewport', '')
													.class(
														'editor-viewport absolute inset-0 flex min-h-0 min-w-0 select-none overflow-auto px-6 pb-[5.75rem] pt-[4.75rem] max-[900px]:px-4 max-[900px]:pb-[8.5rem] max-[900px]:pt-[4.5rem]',
														!editing && 'is-view',
														!editing && viewZoomed && 'is-view-zoomed',
														stage.panning && 'is-panning',
														stage.panReady && 'is-pan-ready',
													)
													.children(
														!editing &&
															!stage.loaded &&
															h.img
																.key('placeholder')
																.attrs({ src: active.src, alt: active.alt, draggable: 'false' })
																.class(
																	'pointer-events-none relative z-[2] m-auto block h-full w-full shrink-0 object-contain',
																),
														h.div
															.key('canvas')
															.attr('data-editor-canvas', '')
															.class(
																'editor-canvas relative z-[2] m-auto shrink-0',
																!stage.loaded && 'hidden',
															),
													),
												h.div
													.attrs({ 'data-fit-bounds': '', 'aria-hidden': 'true' })
													.class(
														'pointer-events-none absolute inset-x-6 bottom-[5.75rem] top-[4.75rem] z-[3] max-[900px]:inset-x-4 max-[900px]:bottom-[8.5rem] max-[900px]:top-[4.5rem]',
													),
											),
									active !== undefined &&
										(editing
											? [toolbar(h, intl, stage), controls(h, intl, model, busyOf(model, saving))]
											: viewBar(h, intl, {
													index,
													count: items.length,
													viewZoom,
													viewZoomed,
													canViewZoomIn: stage.canZoomIn && viewZoom < MAX_VIEW_ZOOM,
													editable: h.props.editable !== false,
													actions: h.slots.actions,
												})),
								),
						),
					),
				),
		})
	},
})

const tooltipButton = (
	h: Html.H<Message>,
	key: string,
	label: string,
	icon: typeof XIcon,
	message: Message,
	options: { readonly disabled?: boolean; readonly tooltip?: boolean } = {},
) => {
	const button = IconButton(h, { label, type: 'quiet', disabled: options.disabled ?? false })
		.on('click', message)
		.children(icon(h).attr('aria-hidden', 'true'))
	return options.tooltip === false
		? button.key(key)
		: Tooltip(h, { key, text: label, trigger: button })
}

const viewBar = (
	h: Html.H<Message>,
	intl: VIntl,
	{
		index,
		count,
		viewZoom,
		viewZoomed,
		canViewZoomIn,
		editable,
		actions,
	}: {
		readonly index: number
		readonly count: number
		readonly viewZoom: number
		readonly viewZoomed: boolean
		readonly canViewZoomIn: boolean
		readonly editable: boolean
		readonly actions: View.Content<Message>
	},
) =>
	h.div
		.key('view-bar')
		.class(barClass, 'max-w-[calc(100%_-_3rem)]')
		.children(
			count > 1 &&
				h.div
					.key('paging')
					.class('flex items-center gap-2')
					.children(
						tooltipButton(
							h,
							'previous',
							intl.formatMessage(messages.previous),
							LeftArrowIcon,
							Message.Navigated({ offset: -1 }),
							{ tooltip: false },
						),
						h.span
							.attr('aria-live', 'polite')
							.class(
								'flex min-w-14 justify-center gap-1 text-base font-semibold leading-5 tabular-nums text-secondary',
							)
							.children(
								h.strong.class('font-semibold text-contrast').children(String(index + 1)),
								h.span.children(`/ ${count}`),
							),
						tooltipButton(
							h,
							'next',
							intl.formatMessage(messages.next),
							RightArrowIcon,
							Message.Navigated({ offset: 1 }),
							{ tooltip: false },
						),
					),
			count > 1 && divider(h, 'paging-divider'),
			h.div
				.key('zoom')
				.class('flex items-center gap-2')
				.children(
					tooltipButton(
						h,
						'zoom-out',
						intl.formatMessage(messages.zoomOut),
						ZoomOutIcon,
						Message.Requested({ action: { _tag: 'ViewZoom', zoom: viewZoom / ZOOM_STEP } }),
						{ disabled: !viewZoomed },
					),
					Tooltip(h, {
						key: 'fit',
						text: intl.formatMessage(messages.fitToWorkspace),
						trigger: Button(h, { type: 'quiet' })
							.class('w-16 px-2 tabular-nums text-secondary')
							.on('click', Message.Requested({ action: { _tag: 'ResetView' } }))
							.children(`${Math.round(viewZoom * 100)}%`),
					}),
					tooltipButton(
						h,
						'zoom-in',
						intl.formatMessage(messages.zoomIn),
						ZoomInIcon,
						Message.Requested({ action: { _tag: 'ViewZoom', zoom: viewZoom * ZOOM_STEP } }),
						{ disabled: !canViewZoomIn },
					),
				),
			divider(h, 'zoom-divider'),
			editable &&
				tooltipButton(
					h,
					'edit',
					intl.formatMessage(messages.edit),
					EditIcon,
					Message.ClickedEdit(),
				),
			h.div.key('actions').class('flex items-center gap-2').children(actions),
			divider(h, 'actions-divider'),
			tooltipButton(h, 'close', intl.formatMessage(messages.close), XIcon, Message.ClickedClose(), {
				tooltip: false,
			}),
		)

const toolbar = (h: Html.H<Message>, intl: VIntl, stage: StageState) =>
	h.div
		.key('toolbar')
		.attrs({ role: 'toolbar', 'aria-label': intl.formatMessage(messages.annotationTools) })
		.class(
			'absolute left-6 top-1/2 z-10 flex -translate-y-1/2 flex-col items-center gap-2 rounded-xl border border-solid border-white/10 bg-surface-3 px-3 py-2.5 shadow-[0_1rem_3rem_rgb(0_0_0_/_32%)] max-[900px]:bottom-[5.25rem] max-[900px]:left-1/2 max-[900px]:top-auto max-[900px]:-translate-x-1/2 max-[900px]:translate-y-0 max-[900px]:flex-row',
		)
		.children(
			toolGroups.flatMap((group, groupIndex) => [
				groupIndex > 0 &&
					h.div
						.key(`group-${groupIndex}`)
						.class('h-px w-6 bg-white/10 max-[900px]:h-6 max-[900px]:w-px'),
				...group.map((option) => {
					const label = intl.formatMessage(option.message)
					const selected = stage.tool === option.id
					return Tooltip(h, {
						key: option.id,
						text: `${label} (${option.shortcut})`,
						trigger: IconButton(h, {
							label,
							type: 'quiet',
							...(selected ? { color: 'brand' } : {}),
						})
							.attr('aria-pressed', selected ? 'true' : 'false')
							.class(selected && '!bg-brand-highlight shadow-[inset_0_0_0_1px_var(--color-brand)]')
							.on('click', Message.Requested({ action: { _tag: 'SetTool', tool: option.id } }))
							.children(option.icon(h)),
					})
				}),
			]),
		)

const controls = (
	h: Html.H<Message>,
	intl: VIntl,
	model: { readonly stage: StageState; readonly saveMenu: boolean },
	busy: boolean,
) => {
	const { stage } = model
	const kind = stage.propertyValueKind
	const value = kind === 'size' ? stage.fontSize : stage.strokeWidth
	const min = kind === 'size' ? 12 : 1
	const max = kind === 'size' ? 120 : 40
	const propertyLabel = intl.formatMessage(kind === 'size' ? messages.size : messages.width)
	const setValue = (input: string) => {
		const next = Number(input)
		if (!Number.isFinite(next)) return undefined
		const normalized = Math.min(max, Math.max(min, Math.round(next)))
		return Message.Requested({
			action:
				kind === 'size'
					? { _tag: 'SetFontSize', size: normalized }
					: { _tag: 'SetStrokeWidth', width: normalized },
		})
	}
	const begin = Message.Requested({ action: { _tag: 'BeginPropertyEdit' } })
	const commit = Message.Requested({ action: { _tag: 'CommitPropertyEdit' } })
	const hasPropertyControls =
		stage.showCropControls || stage.showEraserMode || stage.hasColorProperty || kind !== null
	const colourLabel = intl.formatMessage(messages.colour)
	return h.div
		.key('controls')
		.class(
			barClass,
			'w-max max-w-[calc(100%_-_3rem)] max-[900px]:flex-wrap max-[900px]:justify-center',
		)
		.children(
			hasPropertyControls &&
				h.div
					.key('properties')
					.class('flex min-w-0 items-center gap-2')
					.children(
						stage.showCropControls &&
							h.div
								.key('crop')
								.class('flex items-center gap-2')
								.children(
									h.span
										.class('shrink-0 text-base font-semibold leading-5 tabular-nums text-white/60')
										.children(
											intl.formatMessage(messages.cropDimensions, {
												width: stage.cropWidth,
												height: stage.cropHeight,
											}),
										),
									Button(h, { type: 'quiet', disabled: !stage.canResetCrop })
										.on('click', Message.Requested({ action: { _tag: 'ResetCrop' } }))
										.children(intl.formatMessage(messages.resetCrop)),
								),
						stage.showEraserMode &&
							h.div.key('eraser-mode').children(
								Chips(h, {
									items: EraserMode.literals,
									selected: stage.eraserMode,
									onInput: (mode) =>
										Message.Requested({
											action: { _tag: 'SetEraserMode', mode: mode ?? stage.eraserMode },
										}),
									formatLabel: (mode) =>
										intl.formatMessage(mode === 'element' ? messages.element : messages.area),
									ariaLabel: intl.formatMessage(messages.eraserMode),
									size: 'small',
									hideCheckmarkIcon: true,
								}),
							),
						stage.hasColorProperty &&
							h.label
								.key('colour')
								.attr('title', colourLabel)
								.class(
									'relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-xl transition-[filter,box-shadow] hover:brightness-125 focus-within:ring-4 focus-within:ring-brand-shadow',
								)
								.children(
									h.span
										.class('size-full rounded-xl border border-solid border-surface-5')
										.style({ backgroundColor: stage.color }),
									h.input
										.attrs({ type: 'color', value: stage.color, 'aria-label': colourLabel })
										.class('absolute inset-0 size-full cursor-pointer opacity-0')
										.on('focusin', begin)
										.on('input', ({ value }) =>
											Message.Requested({ action: { _tag: 'SetColor', color: value } }),
										)
										.on('change', commit),
								),
						kind !== null &&
							h.div
								.key('property')
								.class('flex w-52 min-w-0 items-center gap-2')
								.on('focusin', begin)
								.on('pointerdown', begin)
								.on('focusout', commit)
								.children(
									h.span
										.class('shrink-0 text-base font-semibold leading-5 text-white/60')
										.children(propertyLabel),
									h.input
										.attrs({
											type: 'range',
											value: String(value),
											min: String(min),
											max: String(max),
											step: '1',
											'aria-label': propertyLabel,
										})
										.class('editor-property-range min-w-0 flex-1')
										.style({ '--property-progress': `${((value - min) / (max - min)) * 100}%` })
										.on('input', ({ value: next }) => setValue(next))
										.on('change', commit),
									h.input
										.attrs({
											type: 'number',
											value: String(value),
											min: String(min),
											max: String(max),
											step: '1',
											'aria-label': propertyLabel,
										})
										.class(
											'editor-property-value h-9 w-12 shrink-0 rounded-xl border border-solid border-surface-5 bg-surface-4 px-1 text-center text-base font-semibold leading-5 tabular-nums text-white outline-none focus:ring-4 focus:ring-brand-shadow',
										)
										.on('input', ({ value: next }) => setValue(next))
										.on('change', commit),
								),
					),
			hasPropertyControls && divider(h, 'properties-divider'),
			h.div
				.key('history')
				.class('flex items-center gap-2')
				.children(
					stage.canDelete &&
						tooltipButton(
							h,
							'delete',
							intl.formatMessage(messages.deleteSelection),
							TrashIcon,
							Message.Requested({ action: { _tag: 'DeleteSelection' } }),
						),
					tooltipButton(
						h,
						'undo',
						intl.formatMessage(messages.undo),
						UndoIcon,
						Message.Requested({ action: { _tag: 'Undo' } }),
						{ disabled: !stage.canUndo },
					),
					tooltipButton(
						h,
						'redo',
						intl.formatMessage(messages.redo),
						RedoIcon,
						Message.Requested({ action: { _tag: 'Redo' } }),
						{ disabled: !stage.canRedo },
					),
					tooltipButton(
						h,
						'zoom-out',
						intl.formatMessage(messages.zoomOut),
						ZoomOutIcon,
						Message.Requested({ action: { _tag: 'Zoom', zoom: stage.zoom - 0.1 } }),
						{ disabled: !stage.canZoomOut },
					),
					Tooltip(h, {
						key: 'fit',
						text: intl.formatMessage(messages.fitToWorkspace),
						trigger: Button(h, { type: 'quiet' })
							.class('w-16 px-2 tabular-nums text-white/60')
							.on('click', Message.Requested({ action: { _tag: 'Fit' } }))
							.children(
								stage.isFit ? intl.formatMessage(messages.fit) : `${Math.round(stage.zoom * 100)}%`,
							),
					}),
					tooltipButton(
						h,
						'zoom-in',
						intl.formatMessage(messages.zoomIn),
						ZoomInIcon,
						Message.Requested({ action: { _tag: 'Zoom', zoom: stage.zoom + 0.1 } }),
						{ disabled: !stage.canZoomIn },
					),
				),
			divider(h, 'save-divider'),
			Button(h, { type: 'quiet', disabled: busy })
				.on('click', Message.ClickedCancel())
				.children(
					XIcon(h).attr('aria-hidden', 'true'),
					intl.formatMessage(commonMessages.cancelButton),
				),
			saveButton(h, intl, model.saveMenu, busy),
		)
}

/** "Save copy", with "Overwrite" in its menu: the old `SplitButton`. */
const saveButton = (h: Html.H<Message>, intl: VIntl, open: boolean, busy: boolean) =>
	ButtonGroup(h, { label: intl.formatMessage(messages.saveImage) }).children(
		Button(h, { type: 'colored', color: 'brand', disabled: busy })
			.on('click', Message.ClickedSave({ mode: 'create_copy' }))
			.children(SaveIcon(h).attr('aria-hidden', 'true'), intl.formatMessage(messages.saveAsCopy)),
		Popover(h, {
			props: { open, side: 'top', align: 'end', sideOffset: 8, collisionPadding: 8 },
			onEmit: {
				RequestedOpen: () => Message.ToggledSaveMenu({ open: true }),
				RequestedClose: () => Message.ToggledSaveMenu({ open: false }),
				Settled: () => undefined,
			},
			view: (popover) =>
				h.span.class('contents').children(
					popover
						.trigger({
							element: ButtonFrame(h.button, {
								type: 'colored',
								color: 'brand',
								iconOnly: true,
								nativeType: 'button',
							}).attr('aria-label', intl.formatMessage(messages.moreSaveOptions)),
							disabled: busy,
						})
						.children(DropdownIcon(h).attr('aria-hidden', 'true')),
					popover.portal(h.div)?.children(
						popover.positioner(h.div.key('positioner').class('v-popper--theme-dropdown')).children(
							popover
								.popup(
									h.div.class('floating-menu v-popper__inner text-sm font-medium text-contrast'),
								)
								.children(
									h.div
										.attr('role', 'menu')
										.class('flex min-w-40 flex-col p-1')
										.children(
											h.button
												.attrs({ type: 'button', role: 'menuitem' })
												.class(
													'flex w-full cursor-pointer items-center gap-2 rounded-lg border-none bg-transparent px-3 py-2 text-left text-primary hover:bg-button-bg hover:text-contrast',
												)
												.on('click', Message.ClickedSave({ mode: 'replace_edit' }))
												.children(
													SaveIcon(h).class('size-5').attr('aria-hidden', 'true'),
													intl.formatMessage(messages.overwrite),
												),
										),
								),
						),
					),
				),
		}),
	)
