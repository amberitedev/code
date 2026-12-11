import './NewModal.css'

import XIcon from '@modrinth/assets/icons/x.svg?view'
import { Effect, Queue, Schema, Stream } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { Mount, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
	getModalStackZBase,
	isTopmostModal,
	MODAL_CONTAINER_Z_OFFSET,
	MODAL_OVERLAY_Z_OFFSET,
	MODAL_TAURI_Z_OFFSET,
	modalCountAtom,
	modalStack,
	popModal,
	pushModal,
} from '../../composables/modal-stack.ts'
import { TooltipMount } from '../../directives/tooltip.ts'
import { I18n } from '../../providers/i18n.ts'
import { ModalBehavior } from '../../providers/modal-behavior.ts'
import {
	initialScrollIndicatorState,
	ScrollIndicatorMount,
	ScrollIndicatorState,
} from '../../composables/scroll-indicator.ts'
import { Teleport } from '../../teleport.ts'
import { Transition } from '../../transition.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { IconButton } from '../base/buttons/IconButton.ts'

const scoped = 'data-v-e274a1f1'

// closed: nothing rendered. opening: rendered, not yet shown (50 ms). hiding: fading out (300 ms).
const Phase = Schema.Literals(['closed', 'opening', 'visible', 'hiding'])

const Message = UiSchema.TaggedEnum({
	ChangedOpen: { open: Schema.Boolean },
	Showed: {},
	Hid: {},
	RequestedClose: {},
	ClickedOutside: {},
	Stacked: { depth: Schema.Number },
	Pointed: { x: Schema.Number, y: Schema.Number },
	Scrolled: { fades: ScrollIndicatorState },
})

export const NewModalEvents = UiSchema.TaggedEnum({
	/** It started to hide, closed by the user or by `open`. A parent sets `open` false on it. */
	Hide: {},
	/** It finished hiding and left the page. */
	AfterHide: {},
})

const FOCUSABLE_SELECTOR =
	'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

// Every NewModal kept whether the last input was a key press, from the moment it was created.
let keyboard = false
if (typeof window !== 'undefined') {
	window.addEventListener(
		'keydown',
		(event) => {
			if (!event.metaKey && !event.altKey && !event.ctrlKey) keyboard = true
		},
		true,
	)
	window.addEventListener('pointerdown', () => (keyboard = false), true)
}

const focusableIn = (dialog: HTMLElement) =>
	Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
		(el) =>
			!el.closest('[inert]') &&
			(el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0),
	)

const focus = (el: HTMLElement) =>
	el.focus({ preventScroll: true, focusVisible: keyboard } as FocusOptions)

// PORT: the `initialFocus` prop.
const focusModal = (dialog: HTMLElement) => {
	const inside = () => dialog.contains(dialog.ownerDocument.activeElement)
	if (keyboard) {
		for (const el of focusableIn(dialog)) {
			focus(el)
			if (inside()) return true
		}
	}
	focus(dialog)
	if (inside()) return true
	for (const el of focusableIn(dialog)) {
		focus(el)
		if (inside()) return true
	}
	return false
}

const trapFocus = (dialog: HTMLElement, event: KeyboardEvent) => {
	const focusable = focusableIn(dialog)
	const first = focusable[0]
	const last = focusable.at(-1)
	if (first === undefined || last === undefined) {
		event.preventDefault()
		return focus(dialog)
	}
	const active = dialog.ownerDocument.activeElement
	const beforeFirst = !!(
		(active?.compareDocumentPosition(first) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING
	)
	const afterLast = !!(
		(active?.compareDocumentPosition(last) ?? 0) & Node.DOCUMENT_POSITION_PRECEDING
	)
	if (!dialog.contains(active)) {
		event.preventDefault()
		focus(event.shiftKey ? last : first)
	} else if (event.shiftKey && (active === first || active === dialog || beforeFirst)) {
		event.preventDefault()
		focus(last)
	} else if (!event.shiftKey && (active === last || afterLast)) {
		event.preventDefault()
		focus(first)
	}
}

/**
 * What NewModal did to its window between `show()` and `hide()`: the modal stack, the page's
 * scroll lock, focus, and the Escape, Tab and mouse listeners. It lives on `.modal-root`.
 */
const ModalWindow = Mount.makeStream(
	'ModalWindow',
	{ args: { hiding: Schema.Boolean, visible: Schema.Boolean, escapes: Schema.Boolean } },
	(root: HTMLElement, first, changes) =>
		Stream.callback<typeof Message.Type, never, AtomRegistry.AtomRegistry>((queue) =>
			Effect.gen(function* () {
				const registry = yield* AtomRegistry.AtomRegistry
				const document = root.ownerDocument
				const window = document.defaultView ?? globalThis.window
				const id = Symbol()
				const dialog = () => root.querySelector<HTMLElement>('[role="dialog"]')
				const center = () =>
					Queue.offerUnsafe(
						queue,
						Message.Pointed({
							x: Math.round(window.innerWidth / 2),
							y: Math.round(window.innerHeight / 2),
						}),
					)
				let args = first
				let held = false
				let previousFocus: Element | null = null
				const onKeydown = (event: KeyboardEvent) => {
					if (!isTopmostModal(document, id) || event.defaultPrevented) return
					const body = dialog()
					if (event.key === 'Tab' && body) return trapFocus(body, event)
					if (args.escapes && event.key === 'Escape')
						Queue.offerUnsafe(queue, Message.RequestedClose())
				}
				const onMousedown = (event: MouseEvent) =>
					Queue.offerUnsafe(queue, Message.Pointed({ x: event.clientX, y: event.clientY }))
				// PORT: the `beforeunload` listener, for `warnOnClose`.
				const hold = () => {
					const depth = Array.from(document.querySelectorAll<HTMLElement>('[data-modal-root]'))
						.filter((other) => other !== root)
						.reduce((next, other) => {
							const depth = Number(other.dataset.modalDepth)
							return Number.isFinite(depth) ? Math.max(next, depth + 1) : next + 1
						}, 0)
					Queue.offerUnsafe(
						queue,
						Message.Stacked({ depth: Math.max(modalStack(document).length, depth) }),
					)
					previousFocus = document.activeElement
					pushModal(document, id)
					registry.set(modalCountAtom, modalStack(document).length)
					document.body.style.overflow = 'hidden'
					window.addEventListener('keydown', onKeydown)
					window.addEventListener('mousedown', onMousedown)
					center()
					held = true
				}
				const release = () => {
					if (!held) return
					held = false
					popModal(document, id)
					registry.set(modalCountAtom, modalStack(document).length)
					if (modalStack(document).length === 0) document.body.style.overflow = ''
					window.removeEventListener('keydown', onKeydown)
					window.removeEventListener('mousedown', onMousedown)
				}
				const scheduleFocus = (attempt: number) => {
					const body = dialog()
					if ((body && focusModal(body)) || attempt >= 10) return
					window.requestAnimationFrame(() => scheduleFocus(attempt + 1))
				}
				const follow = (next: typeof first) => {
					if (next.hiding && !args.hiding) {
						center()
						release()
						if (previousFocus instanceof HTMLElement) previousFocus.focus()
						previousFocus = null
					}
					if (!next.hiding && args.hiding) hold()
					if (next.visible && !args.visible) scheduleFocus(0)
					args = next
				}
				yield* Effect.addFinalizer(() => Effect.sync(release))
				if (!first.hiding) hold()
				yield* Effect.forkScoped(
					Stream.runForEach(changes, (next) => Effect.sync(() => follow(next))),
				)
			}),
		),
)

/**
 * The modal every App dialog is drawn in. The parent owns `open`; NewModal fades in and out
 * around it, and stays on the page while it hides. Closing by Escape, the X or a click outside
 * emits `Hide`, which the parent answers by setting `open` false:
 *
 * ```ts
 * NewModal(h, {
 *   props: { open: model.open, header: 'Choose a Core', maxWidth: '460px' },
 *   onEmit: { Hide: () => Message.ClosedModal() },
 *   slots: { body: h.div.children(...) },
 * })
 * ```
 *
 * A `<template #actions>` goes in the `actions` slot with `hasActions: true`.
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
		// PORT: animateResize, the mobile sheet's drag to dismiss, warnOnClose, initialFocus, and
		// `transitionContent`.
	}),
	model: Schema.Struct({
		id: Schema.String,
		phase: Phase,
		depth: Schema.Number,
		mouseX: Schema.Number,
		mouseY: Schema.Number,
		fades: ScrollIndicatorState,
	}),
	message: Message,
	events: NewModalEvents,
	slots: ['title', 'headerActions', 'body', 'actions'],
	reads: { intl: I18n, behavior: { owner: ModalBehavior, optional: true } },
}).make({
	init: () => ({
		id: `modal-${Math.random().toString(36).slice(2, 9)}`,
		phase: 'closed' as const,
		depth: 0,
		mouseX: 0,
		mouseY: 0,
		fades: initialScrollIndicatorState,
	}),
	update: ($, message) => {
		const { phase } = $.model
		const shown = phase === 'opening' || phase === 'visible'
		const hide = () =>
			$.props.blockHide
				? $.model
				: $.evolve({ phase: 'hiding' }).emit(NewModalEvents.Hide())
		const closable = $.props.closable !== false && $.props.disableClose !== true
		return Message.match(message, {
			ChangedOpen: ({ open }) =>
				open
					? phase === 'closed' || phase === 'hiding'
						? $.evolve({ phase: 'opening' })
						: $.model
					: shown
						? hide()
						: $.model,
			Showed: () => (phase === 'opening' ? $.evolve({ phase: 'visible' }) : $.model),
			Hid: () =>
				phase === 'hiding'
					? $.evolve({ phase: 'closed' }).emit(NewModalEvents.AfterHide())
					: $.model,
			RequestedClose: () => (shown && $.props.disableClose !== true ? hide() : $.model),
			ClickedOutside: () =>
				shown && closable && $.props.closeOnClickOutside !== false ? hide() : $.model,
			Stacked: ({ depth }) => $.evolve({ depth }),
			Pointed: ({ x, y }) => $.evolve({ mouseX: x, mouseY: y }),
			Scrolled: ({ fades }) => $.evolve({ fades }),
		})
	},
	subscriptions: ({ props, model }) => [
		Subscription.make('open', props.open, (open) => Stream.make(Message.ChangedOpen({ open }))),
		model.phase === 'opening' &&
			Subscription.make(
				'show',
				Stream.fromEffect(Effect.sleep('50 millis').pipe(Effect.as(Message.Showed()))),
			),
		model.phase === 'hiding' &&
			Subscription.make(
				'hide',
				Stream.fromEffect(Effect.sleep('300 millis').pipe(Effect.as(Message.Hid()))),
			),
	],
	view: (h, model) => {
		const {
			header,
			hideHeader = false,
			closable = true,
			closeOnEsc = true,
			danger = false,
			disableClose = false,
			mergeHeader = false,
			noPadding = false,
			actionsDivider = false,
			hasActions = false,
			scrollable = false,
			mobileSheet = false,
		} = h.props
		const visible = model.phase === 'visible'
		const noblur = h.props.noblur ?? h.reads.behavior?.noblur ?? false
		const fade = h.props.fade ?? (danger ? 'danger' : 'standard')
		const zBase = getModalStackZBase(model.depth)
		const headerId = `${model.id}-header`
		const closeLabel = h.reads.intl.formatMessage(commonMessages.closeButton)
		const edgeFade = (shown: boolean, edge: 'top' | 'bottom') =>
			Transition(h, {
				key: `${edge}-fade`,
				props: {
					enterActiveClass: 'transition-all duration-200 ease-out',
					enterFromClass: 'opacity-0 max-h-0',
					enterToClass: 'opacity-100 max-h-6',
					leaveActiveClass: 'transition-all duration-200 ease-in',
					leaveFromClass: 'opacity-100 max-h-6',
					leaveToClass: 'opacity-0 max-h-0',
				},
				view: (transition) =>
					transition.el(
						shown &&
							h.div
								.attr(scoped, '')
								.class(
									edge === 'top'
										? 'pointer-events-none absolute left-0 right-0 top-0 z-10 h-6 bg-gradient-to-b from-bg-raised to-transparent'
										: 'pointer-events-none absolute bottom-0 left-0 right-0 z-10 h-6 bg-gradient-to-t from-bg-raised to-transparent',
								),
					),
			})
		const closeButton = (type: 'base' | 'quiet' = 'base') =>
			IconButton(h, { label: closeLabel, type, disabled: disableClose })
				.attr(scoped, '')
				.onMount(TooltipMount({ text: closeLabel }))
				.on('click', Message.RequestedClose())
				.children(XIcon(h).attr(scoped, '').attr('aria-hidden', 'true'))

		const root = h.div
			.attr(scoped, '')
			.class('modal-root')
			.style({
				'--modal-max-width': h.props.maxWidth ?? '60rem',
				'--modal-width': h.props.width ?? 'fit-content',
				'--modal-mouse-x-offset': `calc((-50vw + ${model.mouseX}px) / 16)`,
				'--modal-mouse-y-offset': `calc((-50vh + ${model.mouseY}px) / 16)`,
			})
			.attr('data-modal-root', '')
			.attr('data-modal-id', model.id)
			.attr('data-modal-depth', String(model.depth))
			.onMount(
				ModalWindow({
					hiding: model.phase === 'hiding',
					visible,
					escapes: closeOnEsc && closable,
				}),
			)
			.children(
				// PORT: the drag threshold (4px of screen movement), which needs the click's screenX.
				h.div
					.attr(scoped, '')
					.class(visible && 'shown', 'tauri-overlay')
					.style({ zIndex: String(zBase + MODAL_TAURI_Z_OFFSET) })
					.attr('data-tauri-drag-region', '')
					.on('click', Message.ClickedOutside()),
				h.div
					.attr(scoped, '')
					.class('modal-overlay', visible && 'shown', noblur && 'noblur', fade)
					.style({ zIndex: String(zBase + MODAL_OVERLAY_Z_OFFSET) })
					.on('click', Message.ClickedOutside()),
				h.div
					.attr(scoped, '')
					.class('modal-container', visible && 'shown', mobileSheet && 'mobile-sheet')
					.style({ zIndex: String(zBase + MODAL_CONTAINER_Z_OFFSET) })
					.children(
						h.div
							.attr(scoped, '')
							.attrs({
								role: 'dialog',
								'aria-modal': 'true',
								tabindex: '-1',
								'aria-labelledby': h.props.ariaLabelledby ?? (hideHeader ? undefined : headerId),
								'aria-label': hideHeader ? header : undefined,
							})
							.class(
								'modal-body flex flex-col bg-bg-raised rounded-2xl border border-solid border-surface-5 outline-none',
								h.props.bodyClass,
							)
							.children(
								mobileSheet &&
									h.div
										.attr(scoped, '')
										.attr('aria-hidden', 'true')
										.class('sheet-handle')
										.attr('data-sheet-drag-handle', ''),
								!hideHeader &&
									h.div
										.attr(scoped, '')
										.attr('data-tauri-drag-region', '')
										.class(
											'grid grid-cols-[1fr_auto] items-center gap-4 p-6 border-solid border-0 border-b-[1px] border-surface-5 max-w-full',
										)
										.children(
											h.div
												.attr(scoped, '')
												.id(headerId)
												.class('flex text-wrap break-words items-center gap-3 min-w-0')
												.children(
													// PORT: the `title` slot's fallback; a modal fills the slot or gives `header`.
													header !== undefined
														? h.span
																.attr(scoped, '')
																.class('text-2xl font-semibold text-contrast')
																.children(header)
														: h.slots.title,
												),
											h.div
												.attr(scoped, '')
												.class('flex items-center gap-2')
												.children(h.slots.headerActions, closable && closeButton()),
										),
								mergeHeader &&
									closable &&
									h.div
										.attr(scoped, '')
										.class('absolute top-4 right-4 z-10')
										.children(closeButton('quiet')),
								scrollable
									? h.div
											.key('scrollable')
											.attr(scoped, '')
											.class('relative flex-1 min-h-0 flex flex-col')
											.children(
												edgeFade(model.fades.showTopFade, 'top'),
												h.div
													.attr(scoped, '')
													.attr('data-modal-content', '')
													.class(
														'flex-1 min-h-0 overflow-y-auto',
														!noPadding && 'p-6',
														hasActions && !actionsDivider && !noPadding && '!pb-1',
														mergeHeader && closable && !noPadding && 'pt-12',
													)
													.style({ maxHeight: h.props.maxContentHeight ?? '70vh' })
													.onMount(
														ScrollIndicatorMount({}).pipe(
															Mount.map((fades) => Message.Scrolled({ fades })),
														),
													)
													.children(h.slots.body),
												edgeFade(model.fades.showBottomFade, 'bottom'),
											)
									: h.div
											.key('content')
											.attr(scoped, '')
											.attr('data-modal-content', '')
											.class(
												'min-h-0',
												!noPadding && 'overflow-y-auto p-6',
												hasActions && !actionsDivider && !noPadding && '!pb-1',
												mergeHeader && closable && !noPadding && 'pt-12',
											)
											.children(h.slots.body),
								hasActions &&
									h.div
										.attr(scoped, '')
										.class(
											actionsDivider && 'pt-4 border-0 border-t border-solid border-surface-5',
											!actionsDivider && !noPadding && 'pt-3',
											'p-4',
										)
										.children(h.slots.actions),
							),
					),
			)

		// The anchor stays where the modal was declared; the modal shows at the end of `body`.
		return h.span
			.attr(scoped, '')
			.attr('hidden', '')
			.onMount(Teleport({ to: 'body' }))
			.children(model.phase !== 'closed' && root)
	},
})
