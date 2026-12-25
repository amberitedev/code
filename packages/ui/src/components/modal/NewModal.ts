import '../base/ScrollArea.css'
import './NewModal.css'

import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Dialog, DialogDismissReason, ScrollArea } from 'effect/ui/kit'

import { I18n } from '../../providers/i18n.ts'
import { ModalBehavior } from '../../providers/modal-behavior.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { IconButton } from '../base/buttons/IconButton.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { AnimateResizeMount } from './animate-resize.ts'
import { SheetDragMount } from './sheet-drag.ts'

/**
 * Where the page was last pressed, and when. A modal opens sliding in from there, as the old
 * `NewModal` did from the click event that opened it. A modal opened with no press just before
 * (the old `show()` with no event) opens from the middle.
 */
const lastPress = { x: 0, y: 0, at: Number.NEGATIVE_INFINITY }
/**
 * How the page was last used. Like the old `NewModal`, a modal opened by a press focuses without a
 * ring, so its Close button shows no ring or tooltip, and one opened by a key shows the ring.
 */
let lastInput: 'mouse' | 'keyboard' = 'mouse'
globalThis.addEventListener?.(
	'pointerdown',
	(event) => {
		lastPress.x = event.clientX
		lastPress.y = event.clientY
		lastPress.at = performance.now()
		lastInput = 'mouse'
	},
	{ capture: true },
)
globalThis.addEventListener?.(
	'keydown',
	({ metaKey, altKey, ctrlKey }) => {
		if (!metaKey && !altKey && !ctrlKey) lastInput = 'keyboard'
	},
	{ capture: true },
)
/** How the page was last used, for a dialog's `openMethod`. */
export const lastInputMethod = () => lastInput
const PRESS_MS = 1000
const pressOffset = () => {
	const pressed = performance.now() - lastPress.at < PRESS_MS
	return {
		x: pressed ? `calc((-50vw + ${lastPress.x}px) / 16)` : '0px',
		y: pressed ? `calc((-50vh + ${lastPress.y}px) / 16)` : '0px',
	}
}

const Message = UiSchema.TaggedEnum({
	RequestedClose: { reason: DialogDismissReason },
	Closed: {},
})

export const NewModalEvents = UiSchema.TaggedEnum({
	/** The user asked to close it: Escape, the X or a press outside. A parent sets `open` false. */
	Hide: {},
	/** It finished hiding. */
	AfterHide: {},
})

/**
 * The modal every App dialog is drawn in, on the kit's `Dialog`: it sits in the top layer, keeps
 * focus inside and makes the page behind inert. The parent owns `open` and answers `Hide` by
 * setting it false. A `<template #actions>` goes in the `actions` slot with `hasActions: true`.
 */
export const NewModal = Html.component({
	name: 'NewModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		header: Schema.optional(Schema.String),
		hideHeader: Schema.optional(Schema.Boolean),
		closable: Schema.optional(Schema.Boolean),
		closeOnEsc: Schema.optional(Schema.Boolean),
		closeOnClickOutside: Schema.optional(Schema.Boolean),
		noblur: Schema.optional(Schema.Boolean),
		fade: Schema.optional(Schema.Literals(['standard', 'warning', 'danger'])),
		danger: Schema.optional(Schema.Boolean),
		disableClose: Schema.optional(Schema.Boolean),
		mergeHeader: Schema.optional(Schema.Boolean),
		noPadding: Schema.optional(Schema.Boolean),
		maxWidth: Schema.optional(Schema.String),
		width: Schema.optional(Schema.String),
		actionsDivider: Schema.optional(Schema.Boolean),
		hasActions: Schema.optional(Schema.Boolean),
		/** The body scrolls inside `maxContentHeight` (70vh), with fades at the edges. */
		scrollable: Schema.optional(Schema.Boolean),
		maxContentHeight: Schema.optional(Schema.String),
		mobileSheet: Schema.optional(Schema.Boolean),
		/** The old `beforeHide` answering false: a close request does nothing. */
		blockHide: Schema.optional(Schema.Boolean),
		/** Classes and a label the old `$attrs` put on the dialog. */
		bodyClass: Schema.optional(Schema.String),
		ariaLabelledby: Schema.optional(Schema.String),
		/**
		 * Opening focuses the header, not the body's first control. A body element can take the
		 * focus itself with `autofocus`, which the dialog looks for.
		 */
		focusHeader: Schema.optional(Schema.Boolean),
		/** The body eases to a new height when its content changes it. On unless `false`. */
		animateResize: Schema.optional(Schema.Boolean),
		// PORT: the mobile sheet's drag to dismiss.
	}),
	model: Schema.Null,
	message: Message,
	events: NewModalEvents,
	slots: ['title', 'headerActions', 'body', 'actions'],
	reads: {
		intl: I18n,
		behavior: { provider: ModalBehavior, optional: true },
	},
}).make({
	init: () => null,
	update: {
		RequestedClose: ($, { reason }) => {
			const { closable = true, disableClose = false, blockHide = false } = $.props
			const refused =
				blockHide ||
				disableClose ||
				(reason !== 'close-press' && !closable) ||
				(reason === 'escape-key' && $.props.closeOnEsc === false)
			return refused ? $.model : $.emit(NewModalEvents.Hide())
		},
		Closed: ($) => $.emit(NewModalEvents.AfterHide()),
	},
	view: (h) => {
		const {
			open,
			header,
			hideHeader = false,
			closable = true,
			danger = false,
			disableClose = false,
			mergeHeader = false,
			noPadding = false,
			actionsDivider = false,
			hasActions = false,
			scrollable = false,
			mobileSheet = false,
		} = h.props
		const noblur = h.props.noblur ?? h.reads.behavior?.noblur ?? false
		const fade = h.props.fade ?? (danger ? 'danger' : 'standard')
		const closeLabel = h.reads.intl.formatMessage(commonMessages.closeButton)
		// Shown while more content is hidden past that edge, from the kit ScrollArea's root.
		const edgeFade = (edge: 'top' | 'bottom') =>
			h.div.class(
				'pointer-events-none absolute left-0 right-0 z-10 h-6 opacity-0 transition-opacity duration-200',
				edge === 'top'
					? 'top-0 bg-linear-to-b from-bg-raised to-transparent group-data-[overflow-y-start]/scroll:opacity-100'
					: 'bottom-0 bg-linear-to-t from-bg-raised to-transparent group-data-[overflow-y-end]/scroll:opacity-100',
			)
		// Classes, not an element: `ReturnType<typeof h.div>` widens the modal's requirements to `unknown`.
		const body = (...classes: ReadonlyArray<string | false>) =>
			h.div
				.class(...classes)
				.attr('data-modal-content', '')
				.class(
					hasActions && !actionsDivider && !noPadding && '!pb-1',
					mergeHeader && closable && !noPadding && 'pt-12',
				)
				.children(h.slots.body)

		return Dialog(h, {
			props: {
				open,
				disablePointerDismissal: !closable || h.props.closeOnClickOutside === false,
				openMethod: open ? lastInput : undefined,
			},
			onEmit: {
				RequestedOpen: () => undefined,
				RequestedClose: ({ reason }) => Message.RequestedClose({ reason }),
				Settled: ({ open }) => (open ? undefined : Message.Closed()),
			},
			view: (dialog) => {
				const closeButton = (key: string, type: 'base' | 'quiet') =>
					Tooltip(h, {
						key,
						text: closeLabel,
						trigger: dialog
							// `aria-disabled` keeps its tooltip; `RequestedClose` refuses while `disableClose`.
							.close(
								IconButton(h, { label: closeLabel, type }).attr(
									'aria-disabled',
									disableClose ? 'true' : undefined,
								),
							)
							.children(XIcon(h).attr('aria-hidden', 'true')),
					})
				// The portal is in the top layer, so the modal shows over the page from where it is declared.
				return h.span.class('contents').children(
					dialog.portal(h.div)?.children(
						dialog.backdrop(h.div.class('modal-overlay', noblur && 'noblur', fade)),
						dialog
							.viewport(h.div.class('modal-container', mobileSheet && 'mobile-sheet'))
							.style({
								'--modal-max-width': h.props.maxWidth ?? '60rem',
								'--modal-width': h.props.width ?? 'fit-content',
								'--modal-mouse-x-offset': pressOffset().x,
								'--modal-mouse-y-offset': pressOffset().y,
							})
							.children(
								// The window stays draggable by its top edge while a modal is open.
								h.div.class('tauri-overlay').attr('data-tauri-drag-region', ''),
								dialog
									.popup(
										h.div
											.attrs({
												'aria-labelledby': h.props.ariaLabelledby,
												'aria-label': hideHeader ? header : undefined,
											})
											.class(
												'modal-body flex flex-col rounded-2xl border border-solid border-surface-5 bg-bg-raised outline-hidden',
												// The usual input color is a modal's own, which would hide every input in it.
												'[--color-input-bg:var(--surface-4)]',
												h.props.bodyClass,
											)
											.attr(
												'data-sheet-draggable',
												mobileSheet && closable && !disableClose ? '' : undefined,
											)
											.onMount(AnimateResizeMount({ enabled: h.props.animateResize !== false })),
									)
									.children(
										mobileSheet &&
											h.div
												.attr('aria-hidden', 'true')
												.class('sheet-handle')
												.attr('data-sheet-drag-handle', '')
												.onMount(
													SheetDragMount({}).pipe(
														Mount.map(() => Message.RequestedClose({ reason: 'close-press' })),
													),
												),
										!hideHeader &&
											h.div
												.attr('data-tauri-drag-region', '')
												.class(
													'grid max-w-full grid-cols-[1fr_auto] items-center gap-4 border-0 border-b-[1px] border-solid border-surface-5 p-6',
												)
												.children(
													dialog
														.title(
															h.h2
																.class(
																	'm-0 flex min-w-0 items-center gap-3 text-wrap break-words text-base font-normal focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-shadow',
																)
																.attrs(
																	h.props.focusHeader === true
																		? { tabindex: '-1', autofocus: '' }
																		: {},
																),
														)
														.children(
															// PORT: the `title` slot's fallback; a modal fills the slot or gives `header`.
															header !== undefined
																? h.span
																		.class('text-2xl font-semibold text-contrast')
																		.children(header)
																: h.slots.title,
														),
													h.div
														.class('flex items-center gap-2')
														.children(
															h.slots.headerActions,
															closable && closeButton('close', 'base'),
														),
												),
										mergeHeader &&
											closable &&
											h.div
												.class('absolute right-4 top-4 z-10')
												.children(closeButton('merged-close', 'quiet')),
										scrollable
											? ScrollArea(h, {
													key: 'scrollable',
													view: (area) =>
														area
															.root(h.div.class('group/scroll flex min-h-0 flex-1 flex-col'))
															.children(
																edgeFade('top'),
																area
																	.viewport(
																		h.div
																			.class('scroll-area-viewport min-h-0 flex-1')
																			.style({ maxHeight: h.props.maxContentHeight ?? '70vh' }),
																	)
																	.children(area.content(body('!min-w-0', !noPadding && 'p-6'))),
																edgeFade('bottom'),
																area.scrollbar({
																	element: h.div.class('scroll-area-scrollbar'),
																	thumb: h.div.class('scroll-area-thumb'),
																}),
															),
												})
											: body('min-h-0', !noPadding && 'overflow-y-auto p-6').key('content'),
										hasActions &&
											h.div
												.class(
													actionsDivider && 'border-0 border-t border-solid border-surface-5 pt-4',
													!actionsDivider && !noPadding && 'pt-3',
													'p-4',
												)
												.children(h.slots.actions),
									),
							),
					),
				)
			},
		})
	},
})
