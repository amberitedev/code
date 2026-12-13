import type { Placement } from '@floating-ui/dom'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

export type TooltipPlacement = Placement

/** What `v-tooltip` took: text, or text with a show delay and a class for the panel. */
export type TooltipProps =
	| string
	| { text: string; delay?: number | undefined; class?: string | undefined }
	| null
	| undefined

/** What an element with a tooltip shows, kept per element while its tooltip is bound. */
export interface TooltipSource {
	placement: TooltipPlacement
	getText: () => string | null
	/** True when a `Tooltip` component supplies a `popper` slot drawn under its own owner id. */
	hasContent?: boolean | undefined
	/** Owner id for a `Tooltip` drawing its own teleported `popper` slot; omitted for `TooltipDirective`. */
	owner?: string | undefined
	delay?: number | undefined
	theme?: string | undefined
	pinned?: boolean | undefined
	panelClass?: string | undefined
	interactive?: boolean | undefined
}

/** The one tooltip the App shows, drawn by `TooltipDirective` when `owner` is null or by the owning `Tooltip`. */
export interface TooltipState {
	readonly reference: HTMLElement | null
	readonly text: string | null
	readonly placement: TooltipPlacement
	readonly theme: string
	readonly panelClass: string | undefined
	readonly interactive: boolean
	readonly owner: string | null
}

const SHOW_DELAY = 300
const HIDE_DELAY = 400

const CLOSED: TooltipState = {
	reference: null,
	text: null,
	placement: 'top',
	theme: 'tooltip',
	panelClass: undefined,
	interactive: false,
	owner: null,
}

// One tooltip per page, as the old module's `activeTooltip` ref. Elements drive it from their
// own DOM listeners; `ProvideActiveTooltip` follows it for its readers.
let active = CLOSED
const listeners = new Set<(state: TooltipState) => void>()
const setActive = (next: TooltipState) => {
	active = next
	for (const listener of listeners) listener(next)
}

const TooltipStateSchema = Schema.declare(
	(input: unknown): input is TooltipState => typeof input === 'object' && input !== null,
)
const ActiveTooltipMessage = UiSchema.TaggedEnum({ Changed: { state: TooltipStateSchema } })

/** The shown tooltip as a shared key: `reads: { tooltip: ActiveTooltip }`. */
export const ActiveTooltip = Component.sharedKey({
	name: 'ActiveTooltip',
	schema: TooltipStateSchema,
})

/** Follows the page's one tooltip for everything `view` draws. It adds no element. */
export const ProvideActiveTooltip = Html.component({
	name: 'ActiveTooltip',
	model: TooltipStateSchema,
	message: ActiveTooltipMessage,
	shares: { key: ActiveTooltip, value: ({ model }) => model, schema: TooltipStateSchema },
	restore: false,
}).make({
	init: () => active,
	update: (_, { state }) => state,
	subscriptions: () => [
		Subscription.make('active', null, () =>
			Stream.callback<typeof ActiveTooltipMessage.Type>((queue) =>
				Effect.acquireRelease(
					Effect.sync(() => {
						const listener = (state: TooltipState) =>
							Queue.offerUnsafe(queue, ActiveTooltipMessage.Changed({ state }))
						listeners.add(listener)
						return listener
					}),
					(listener) => Effect.sync(() => listeners.delete(listener)),
				),
			),
		),
	],
	parts: () => ({}),
})

const sources = new WeakMap<HTMLElement, TooltipSource>()
let showTimer: ReturnType<typeof setTimeout> | undefined
let hideTimer: ReturnType<typeof setTimeout> | undefined
let pending: HTMLElement | undefined
let hovered: HTMLElement | undefined
let focused: HTMLElement | undefined
let panelHovered = false
let lastOpen = 0

function stopShow() {
	clearTimeout(showTimer)
	showTimer = undefined
	pending = undefined
}

function stopHide() {
	clearTimeout(hideTimer)
	hideTimer = undefined
}

function clear() {
	setActive(CLOSED)
	panelHovered = false
}

function hasTooltipContent(el: HTMLElement) {
	const source = sources.get(el)
	return !!(source?.getText() || source?.hasContent)
}

function open(el: HTMLElement) {
	const source = sources.get(el)
	pending = undefined
	const text = source?.getText() ?? null
	const hasContent = !!source?.hasContent
	if (!text && !hasContent) {
		if (active.reference === el) {
			clear()
		}
		return
	}
	if (active.reference !== el) {
		panelHovered = false
	}
	setActive({
		reference: el,
		text,
		placement: source?.placement ?? 'top',
		theme: source?.theme ?? 'tooltip',
		panelClass: source?.panelClass,
		interactive: !!source?.interactive,
		owner: hasContent ? (source?.owner ?? null) : null,
	})
	lastOpen = Date.now()
}

function show(immediate: boolean) {
	const el = focused ?? hovered
	if (!el || !hasTooltipContent(el)) {
		return
	}
	stopShow()
	stopHide()
	const delay = sources.get(el)?.delay ?? SHOW_DELAY
	if (immediate || active.reference || Date.now() - lastOpen <= delay) {
		open(el)
		return
	}
	pending = el
	showTimer = setTimeout(() => open(el), delay)
}

function hide(el: HTMLElement, immediate: boolean) {
	if (sources.get(el)?.pinned) {
		return
	}
	if (focused ?? hovered) {
		show(true)
		return
	}
	if (panelHovered && active.reference === el) {
		return
	}
	if (pending === el) {
		stopShow()
	}
	if (active.reference !== el) {
		return
	}
	if (immediate) {
		stopHide()
		clear()
		return
	}
	stopHide()
	hideTimer = setTimeout(() => {
		if ((focused ?? hovered) || panelHovered || sources.get(el)?.pinned) {
			return
		}
		if (active.reference !== el) {
			return
		}
		clear()
		stopHide()
	}, HIDE_DELAY)
}

export function bindTooltipSource(el: HTMLElement, source: TooltipSource) {
	const wasPinned = sources.get(el)?.pinned
	sources.set(el, source)
	if (source.pinned || active.reference === el) {
		open(el)
	}
	if (wasPinned && !source.pinned) {
		hide(el, true)
	}
}

export function unbindTooltipSource(el: HTMLElement) {
	sources.delete(el)
	if (pending === el) {
		stopShow()
	}
	if (hovered === el) {
		hovered = undefined
	}
	if (focused === el) {
		focused = undefined
	}
	if (active.reference === el) {
		stopHide()
		clear()
	}
}

function isFocusVisible(el: HTMLElement) {
	const focusedElement = el.ownerDocument.activeElement
	if (!(focusedElement instanceof Element) || !el.contains(focusedElement)) {
		return false
	}
	return focusedElement.matches(':focus-visible')
}

export function tooltipEnter(el: HTMLElement) {
	if (!hasTooltipContent(el)) {
		return
	}
	hovered = el
	show(false)
}

export function tooltipLeave(el: HTMLElement) {
	if (hovered === el) {
		hovered = undefined
	}
	if (focused === el && !isFocusVisible(el)) {
		focused = undefined
	}
	hide(el, false)
}

export function tooltipFocusIn(el: HTMLElement) {
	if (!isFocusVisible(el) || !hasTooltipContent(el)) {
		return
	}
	focused = el
	show(true)
}

export function tooltipFocusOut(el: HTMLElement) {
	if (focused === el) {
		focused = undefined
	}
	hide(el, true)
}

export function tooltipPanelEnter() {
	if (!active.interactive) {
		return
	}
	panelHovered = true
	stopHide()
}

export function tooltipPanelLeave() {
	if (!panelHovered) {
		return
	}
	panelHovered = false
	const el = active.reference
	if (el) {
		hide(el, false)
	}
}

export function dismissTooltip() {
	stopShow()
	stopHide()
	hovered = undefined
	focused = undefined
	lastOpen = 0
	clear()
}

/** `dismissTooltip` from an `update`, as a component that opens a menu calls it. */
export const DismissTooltip = Command.make('DismissTooltip', {}, () =>
	Effect.sync(dismissTooltip).pipe(Effect.as(Component.noop)),
)

/** The placements `v-tooltip` took as modifiers (`v-tooltip.bottom`). */
export const TooltipSide = Schema.Literals(['top', 'right', 'bottom', 'left'])
