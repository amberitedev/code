import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount, UiSchema } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { Tooltips } from '../providers/tooltip.ts'
import { teleportNode } from '../teleport.ts'

export const AnchoredTeleportPlacement = Schema.Literals([
	'bottom-start',
	'bottom-end',
	'bottom-center',
	'top-start',
	'top-end',
	'top-center',
	'right-start',
	'right-end',
	'left-start',
	'left-end',
])
export type AnchoredTeleportPlacement = typeof AnchoredTeleportPlacement.Type

export const AnchoredTeleportSide = Schema.Literals(['top', 'right', 'bottom', 'left'])
export type AnchoredTeleportSide = typeof AnchoredTeleportSide.Type

export interface AnchoredTeleportAnchor {
	getBoundingClientRect(): DOMRect
}

export const AnchoredPoint = Schema.Struct({
	x: Schema.Number,
	y: Schema.Number,
})
export type AnchoredPoint = typeof AnchoredPoint.Type

export const AnchoredPosition = Schema.Struct({
	top: Schema.Number,
	left: Schema.Number,
	visible: Schema.Boolean,
	maxHeight: Schema.NullOr(Schema.Number),
	anchorTop: Schema.NullOr(Schema.Number),
	anchorLeft: Schema.NullOr(Schema.Number),
	resolvedSide: AnchoredTeleportSide,
	expandOrigin: Schema.String,
})
export type AnchoredPosition = typeof AnchoredPosition.Type

export const INITIAL_ANCHORED_POSITION: AnchoredPosition = {
	top: 0,
	left: 0,
	visible: false,
	maxHeight: null,
	anchorTop: null,
	anchorLeft: null,
	resolvedSide: 'bottom',
	expandOrigin: 'top center',
}

const VIEWPORT_PADDING = 8
const ANCHOR_PADDING = 18

export function pointAnchor(x: number, y: number): AnchoredTeleportAnchor {
	const rect = new DOMRect(x, y, 0, 0)
	return { getBoundingClientRect: () => rect }
}

/** Pure geometry calculation matching the original `useAnchoredTeleport` positioning rules. */
export function computeAnchoredPosition(
	triggerRect: Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left' | 'width' | 'height'>,
	panelSize: { readonly width: number; readonly height: number },
	viewport: { readonly width: number; readonly height: number },
	placement: AnchoredTeleportPlacement,
	distance = 8,
	alignOffset = 0,
): AnchoredPosition {
	const alignsEnd = placement.endsWith('end')
	const alignsCenter = placement.endsWith('center')
	const isHorizontal = placement.startsWith('right') || placement.startsWith('left')
	let idealTop: number
	let idealLeft: number
	let maxHeight: number | null = null
	let resolvedSide: AnchoredTeleportSide

	if (isHorizontal) {
		const prefersRight = placement.startsWith('right')
		const spaceRight = viewport.width - triggerRect.right - VIEWPORT_PADDING
		const spaceLeft = triggerRect.left - VIEWPORT_PADDING
		const opensRight = prefersRight
			? panelSize.width + distance <= spaceRight || spaceRight > spaceLeft
			: panelSize.width + distance > spaceLeft && spaceRight > spaceLeft

		resolvedSide = opensRight ? 'right' : 'left'
		idealTop = (alignsEnd ? triggerRect.bottom - panelSize.height : triggerRect.top) + alignOffset
		idealLeft = opensRight
			? triggerRect.right + distance
			: triggerRect.left - panelSize.width - distance
	} else {
		const prefersTop = placement.startsWith('top')
		const spaceBelow = viewport.height - triggerRect.bottom - VIEWPORT_PADDING
		const spaceAbove = triggerRect.top - VIEWPORT_PADDING
		const opensAbove = prefersTop
			? panelSize.height + distance <= spaceAbove || spaceAbove > spaceBelow
			: panelSize.height + distance > spaceBelow && spaceAbove > spaceBelow

		resolvedSide = opensAbove ? 'top' : 'bottom'
		const availableHeight = opensAbove ? spaceAbove : spaceBelow
		if (panelSize.height + distance > availableHeight) {
			maxHeight = Math.max(0, availableHeight - distance)
		}
		idealTop = opensAbove
			? triggerRect.top - (maxHeight ?? panelSize.height) - distance
			: triggerRect.bottom + distance
		if (alignsCenter) {
			const centered = triggerRect.left + triggerRect.width / 2 - panelSize.width / 2
			if (centered < VIEWPORT_PADDING) {
				idealLeft = triggerRect.left
			} else if (centered + panelSize.width > viewport.width - VIEWPORT_PADDING) {
				idealLeft = triggerRect.right - panelSize.width
			} else {
				idealLeft = centered
			}
		} else {
			idealLeft = (alignsEnd ? triggerRect.right - panelSize.width : triggerRect.left) + alignOffset
		}
	}

	const effectiveHeight = maxHeight ?? panelSize.height
	const maxTop = Math.max(VIEWPORT_PADDING, viewport.height - effectiveHeight - VIEWPORT_PADDING)
	const maxLeft = Math.max(VIEWPORT_PADDING, viewport.width - panelSize.width - VIEWPORT_PADDING)
	const panelTop = Math.min(Math.max(idealTop, VIEWPORT_PADDING), maxTop)
	const panelLeft = Math.min(Math.max(idealLeft, VIEWPORT_PADDING), maxLeft)
	const originY = triggerRect.top + triggerRect.height / 2 - panelTop
	const originX = isHorizontal
		? (resolvedSide === 'right' ? triggerRect.right : triggerRect.left) - panelLeft
		: triggerRect.left + triggerRect.width / 2 - panelLeft

	return {
		top: panelTop,
		left: panelLeft,
		visible: true,
		maxHeight,
		anchorTop: isHorizontal
			? Math.min(
					Math.max(triggerRect.top + triggerRect.height / 2 - panelTop, ANCHOR_PADDING),
					Math.max(ANCHOR_PADDING, panelSize.height - ANCHOR_PADDING),
				)
			: null,
		anchorLeft: isHorizontal
			? null
			: Math.min(
					Math.max(triggerRect.left + triggerRect.width / 2 - panelLeft, ANCHOR_PADDING),
					Math.max(ANCHOR_PADDING, panelSize.width - ANCHOR_PADDING),
				),
		resolvedSide,
		expandOrigin: `${originX}px ${originY}px`,
	}
}

export const anchoredPanelStyle = (position: AnchoredPosition): Html.Style => ({
	top: `${position.top}px`,
	left: `${position.left}px`,
	visibility: position.visible ? 'visible' : 'hidden',
	...(position.maxHeight !== null ? { maxHeight: `${position.maxHeight}px` } : {}),
})

export const anchoredAnchorStyle = (position: AnchoredPosition): Html.Style => ({
	...(position.anchorTop !== null ? { top: `${position.anchorTop}px` } : {}),
	...(position.anchorLeft !== null ? { left: `${position.anchorLeft}px` } : {}),
})

export const AnchoredTeleportEvent = UiSchema.TaggedEnum({
	Positioned: { position: AnchoredPosition },
	Closed: {},
})
export type AnchoredTeleportEvent = typeof AnchoredTeleportEvent.Type

const samePosition = (a: AnchoredPosition, b: AnchoredPosition) =>
	a.top === b.top &&
	a.left === b.left &&
	a.visible === b.visible &&
	a.maxHeight === b.maxHeight &&
	a.anchorTop === b.anchorTop &&
	a.anchorLeft === b.anchorLeft &&
	a.resolvedSide === b.resolvedSide &&
	a.expandOrigin === b.expandOrigin

/**
 * Mount placed on a floating panel element to anchor it to its parent trigger (or an explicit
 * `point` / `trigger`), teleport it to `teleportTo` (default `'body'`), track resize/scroll, and
 * emit `AnchoredTeleportEvent.Closed` on outside `pointerdown` or `beforeunload`.
 */
export const AnchoredTeleportMount = Mount.makeStream(
	'AnchoredTeleport',
	{
		args: {
			placement: AnchoredTeleportPlacement,
			distance: Schema.optional(Schema.Number),
			alignOffset: Schema.optional(Schema.Number),
			point: Schema.optional(Schema.NullOr(AnchoredPoint)),
			trigger: Schema.optional(
				Schema.NullOr(
					Schema.declare((input: unknown): input is HTMLElement => input instanceof HTMLElement),
				),
			),
			teleportTo: Schema.optional(Schema.NullOr(Schema.String)),
		},
	},
	(panel: HTMLElement, first, changes) =>
		Stream.callback<AnchoredTeleportEvent, never, Tooltips>((queue) =>
			Effect.gen(function* () {
				const initialParent = panel.parentElement
				const doc = panel.ownerDocument
				const win = doc.defaultView ?? window
				yield* (yield* Tooltips).dismiss

				const targetSelector = first.teleportTo === undefined ? 'body' : first.teleportTo
				if (targetSelector !== null) {
					const release = teleportNode(panel, targetSelector)
					yield* Effect.addFinalizer(() => Effect.sync(release))
				}

				let current = first
				let last: AnchoredPosition | undefined

				const resolveTriggerElement = () =>
					current.point ? null : (current.trigger ?? initialParent)

				const resolveAnchor = (): AnchoredTeleportAnchor | null =>
					current.point ? pointAnchor(current.point.x, current.point.y) : resolveTriggerElement()

				const updatePosition = () => {
					const anchor = resolveAnchor()
					if (!anchor) return
					const scrollRegion =
						panel.querySelector<HTMLElement>('[data-anchored-scroll-region]') ?? panel
					const next = computeAnchoredPosition(
						anchor.getBoundingClientRect(),
						{ width: panel.offsetWidth, height: scrollRegion.scrollHeight },
						{ width: win.innerWidth, height: win.innerHeight },
						current.placement,
						current.distance ?? 8,
						current.alignOffset ?? 0,
					)
					if (last !== undefined && samePosition(last, next)) return
					last = next
					Queue.offerUnsafe(queue, AnchoredTeleportEvent.Positioned({ position: next }))
				}

				const onPointerDown = (event: PointerEvent) => {
					const target = event.target
					if (!(target instanceof Node)) return
					if (resolveTriggerElement()?.contains(target) || panel.contains(target)) return
					if (doc.getElementById('teleports')?.contains(target)) return
					Queue.offerUnsafe(queue, AnchoredTeleportEvent.Closed())
				}

				const onBeforeUnload = () => {
					Queue.offerUnsafe(queue, AnchoredTeleportEvent.Closed())
				}

				const resizeObserver = new ResizeObserver(updatePosition)
				const observeCurrent = () => {
					resizeObserver.disconnect()
					const triggerEl = resolveTriggerElement()
					if (triggerEl) resizeObserver.observe(triggerEl)
					resizeObserver.observe(panel)
				}

				doc.addEventListener('pointerdown', onPointerDown)
				win.addEventListener('resize', updatePosition)
				win.addEventListener('beforeunload', onBeforeUnload)
				win.addEventListener('scroll', updatePosition, true)
				observeCurrent()
				updatePosition()

				yield* Effect.addFinalizer(() =>
					Effect.sync(() => {
						doc.removeEventListener('pointerdown', onPointerDown)
						win.removeEventListener('resize', updatePosition)
						win.removeEventListener('beforeunload', onBeforeUnload)
						win.removeEventListener('scroll', updatePosition, true)
						resizeObserver.disconnect()
					}),
				)

				yield* Stream.runForEach(changes, (next) =>
					Effect.sync(() => {
						current = next
						observeCurrent()
						updatePosition()
					}),
				).pipe(Effect.forkScoped)
			}),
		),
)
