import './TooltipDirective.css'

import { arrow, autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'
import { Effect, Queue, Schema, Stream } from 'effect'
import { Command, Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
	ActiveTooltip,
	type TooltipPlacement,
	tooltipPanelEnter,
	tooltipPanelLeave,
} from '../../providers/tooltip.ts'
import { Teleport } from '../../teleport.ts'
import { Transition } from '../../transition.ts'

// Tooltip.vue's scope id: TooltipDirective drew a hosted Tooltip.
const scoped = 'data-v-e49524e0'

const SIDES = {
	top: { origin: 'center bottom', arrow: 'bottom', rotate: 45 },
	right: { origin: 'left center', arrow: 'left', rotate: 135 },
	bottom: { origin: 'center top', arrow: 'top', rotate: 225 },
	left: { origin: 'right center', arrow: 'right', rotate: 315 },
} as const

const sideOf = (placement: string) => {
	const side = placement.split('-')[0]
	return side === 'right' || side === 'bottom' || side === 'left' ? side : 'top'
}

const Position = {
	x: Schema.Number,
	y: Schema.Number,
	placement: Schema.String,
	arrowX: Schema.NullOr(Schema.Number),
	arrowY: Schema.NullOr(Schema.Number),
}

const FloatEvent = UiSchema.TaggedEnum({
	Positioned: Position,
	// The tooltip moved to an element near the last one, so it glides there.
	Moved: {},
	// It moved far, so it fades out and in again instead.
	Jumped: {},
})
type FloatEvent = typeof FloatEvent.Type

// As @floating-ui/vue rounds `floatingStyles`.
const roundByDPR = (element: Element, value: number) => {
	const dpr = element.ownerDocument.defaultView?.devicePixelRatio || 1
	return Math.round(value * dpr) / dpr
}

/**
 * On the panel's arrow: keeps the panel (the arrow's parent) placed against `reference`, as
 * Tooltip.vue's `useFloating` with `autoUpdate`, and reports where it went.
 */
const FloatTooltip = Mount.makeStream(
	'FloatTooltip',
	{
		args: {
			reference: Schema.declare(
				(input: unknown): input is HTMLElement => input instanceof HTMLElement,
			),
			placement: Schema.String,
		},
	},
	(arrowElement: HTMLElement, first, changes) =>
		Stream.callback<FloatEvent>((queue) =>
			Effect.gen(function* () {
				const floating = arrowElement.parentElement
				if (!floating) return
				const follow = (reference: HTMLElement, placement: string) =>
					autoUpdate(reference, floating, () => {
						void computePosition(reference, floating, {
							placement: placement as TooltipPlacement,
							strategy: 'fixed',
							middleware: [
								offset(8),
								flip(),
								shift({ padding: 8 }),
								arrow({ element: arrowElement }),
							],
						}).then(({ x, y, placement, middlewareData }) => {
							Queue.offerUnsafe(
								queue,
								FloatEvent.Positioned({
									x: roundByDPR(floating, x),
									y: roundByDPR(floating, y),
									placement,
									arrowX: middlewareData.arrow?.x ?? null,
									arrowY: middlewareData.arrow?.y ?? null,
								}),
							)
						})
					})
				let current = first
				let stop = follow(first.reference, first.placement)
				yield* Effect.addFinalizer(() => Effect.sync(() => stop()))
				yield* Stream.runForEach(changes, (next) =>
					Effect.sync(() => {
						if (next.reference === current.reference && next.placement === current.placement) return
						if (next.reference !== current.reference) {
							const from = floating.getBoundingClientRect()
							const to = next.reference.getBoundingClientRect()
							const dx = from.left + from.width / 2 - (to.left + to.width / 2)
							const dy = from.top + from.height / 2 - (to.top + to.height / 2)
							Queue.offerUnsafe(
								queue,
								Math.hypot(dx, dy) > 150 ? FloatEvent.Jumped() : FloatEvent.Moved(),
							)
						}
						current = next
						stop()
						stop = follow(next.reference, next.placement)
					}),
				).pipe(Effect.forkScoped)
			}),
		),
)

const Message = UiSchema.TaggedEnum({
	Floated: { event: FloatEvent },
	StoppedMoving: {},
	EnteredPanel: {},
	LeftPanel: {},
})

const StopMoving = Command.make('StopMovingTooltip', { mode: 'switch' }, () =>
	Effect.sleep('150 millis').pipe(Effect.as(Message.StoppedMoving())),
)

const EnterPanel = Command.make('EnterTooltipPanel', {}, () =>
	Effect.sync(tooltipPanelEnter).pipe(Effect.as(Component.noop)),
)

const LeavePanel = Command.make('LeaveTooltipPanel', {}, () =>
	Effect.sync(tooltipPanelLeave).pipe(Effect.as(Component.noop)),
)

/**
 * The App's one tooltip, which every `TooltipMount` (`v-tooltip`) shows: rendered once at the App
 * root, teleported to `body`.
 */
export const TooltipDirective = Html.component({
	name: 'TooltipDirective',
	model: Schema.Struct({
		...Position,
		moving: Schema.Boolean,
		// A far move shows a new panel.
		jumpKey: Schema.Number,
	}),
	message: Message,
	reads: { tooltip: ActiveTooltip },
}).make({
	init: () => ({
		x: 0,
		y: 0,
		placement: 'top',
		arrowX: null,
		arrowY: null,
		moving: false,
		jumpKey: 0,
	}),
	update: {
		Floated: ($, { event }) =>
			FloatEvent.match(event, {
				Positioned: ({ x, y, placement, arrowX, arrowY }) =>
					$.evolve({ x, y, placement, arrowX, arrowY }),
				Moved: () => $.evolve({ moving: true }).run(StopMoving.make({})),
				Jumped: () => $.evolve({ moving: false, jumpKey: (key) => key + 1 }),
			}),
		StoppedMoving: ($) => $.evolve({ moving: false }),
		EnteredPanel: ($) => $.run(EnterPanel.make({})),
		LeftPanel: ($) => $.run(LeavePanel.make({})),
	},
	view: (h, model) => {
		const { reference, text, placement, theme, panelClass, interactive, owner } = h.reads.tooltip
		const side = SIDES[sideOf(model.placement)]
		return h.span
			.attr('hidden', '')
			.onMount(Teleport({ to: 'body' }))
			.children(
				Transition(h, {
					props: { name: 'tooltip' },
					view: (transition) =>
						transition.el(
							reference !== null &&
								owner === null &&
								!!text &&
								h.div
									.key(String(model.jumpKey))
									.attr(scoped, '')
									.class(
										'v-popper__inner z-[100010] rounded-lg border border-solid border-surface-5 bg-surface-3 px-3 py-1.5 text-sm font-medium text-contrast card-shadow',
										`v-popper--theme-${theme}`,
										model.moving && 'tooltip-moving',
										!interactive && 'pointer-events-none',
										panelClass,
									)
									.style({
										position: 'fixed',
										left: `${model.x}px`,
										top: `${model.y}px`,
										transformOrigin: side.origin,
									})
									.on('pointerenter', Message.EnteredPanel())
									.on('pointerleave', Message.LeftPanel())
									.children(
										text,
										h.div
											.attr(scoped, '')
											.class(
												'tooltip-arrow absolute size-2 border-b border-r border-0 border-solid border-surface-5 bg-surface-3',
											)
											.style({
												left: model.arrowX !== null ? `${model.arrowX}px` : undefined,
												top: model.arrowY !== null ? `${model.arrowY}px` : undefined,
												[side.arrow]: '-5px',
												transform: `rotate(${side.rotate}deg)`,
											})
											.onMount(
												FloatTooltip({ reference, placement }).pipe(
													Mount.map((event) => Message.Floated({ event })),
												),
											),
									),
						),
				}),
			)
	},
})
