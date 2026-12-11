import './Tooltip.css'

import { arrow, autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom'
import { Effect, Queue, Schema, Stream } from 'effect'
import { Command, Component, Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
	ActiveTooltip,
	bindTooltipSource,
	type TooltipPlacement,
	tooltipEnter,
	tooltipFocusIn,
	tooltipFocusOut,
	tooltipLeave,
	tooltipPanelEnter,
	tooltipPanelLeave,
	unbindTooltipSource,
} from '../../providers/tooltip.ts'
import { teleportNode } from '../../teleport.ts'
import { Transition } from '../../transition.ts'

const scoped = 'data-v-e49524e0'

export const FloatingPlacement = Schema.Literals([
	'top',
	'top-start',
	'top-end',
	'right',
	'right-start',
	'right-end',
	'bottom',
	'bottom-start',
	'bottom-end',
	'left',
	'left-start',
	'left-end',
])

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

const FOCUSABLE =
	'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const roundByDPR = (element: Element, value: number) => {
	const dpr = element.ownerDocument.defaultView?.devicePixelRatio || 1
	return Math.round(value * dpr) / dpr
}

const Position = {
	x: Schema.Number,
	y: Schema.Number,
	placement: Schema.String,
	arrowX: Schema.NullOr(Schema.Number),
	arrowY: Schema.NullOr(Schema.Number),
}

const Message = UiSchema.TaggedEnum({
	Positioned: Position,
	EnteredPanel: {},
	LeftPanel: {},
})

const EnterPanel = Command.make('TooltipEnterPanel', {}, () =>
	Effect.sync(tooltipPanelEnter).pipe(Effect.as(Component.noop)),
)

const LeavePanel = Command.make('TooltipLeavePanel', {}, () =>
	Effect.sync(tooltipPanelLeave).pipe(Effect.as(Component.noop)),
)

const TriggerArgs = {
	owner: Schema.String,
	disabled: Schema.Boolean,
	delay: Schema.optional(Schema.Number),
	open: Schema.Boolean,
	placement: FloatingPlacement,
	theme: Schema.String,
	text: Schema.NullOr(Schema.String),
	panelClass: Schema.optional(Schema.String),
	interactive: Schema.Boolean,
	hasContent: Schema.Boolean,
}
type TriggerArgs = Schema.Struct.Type<typeof TriggerArgs>

const BindTooltipTrigger = Mount.make(
	'BindTooltipTrigger',
	{ args: TriggerArgs },
	(el: HTMLElement, first, changes) =>
		Effect.gen(function* () {
			let current = first
			let addedTabIndex = false

			const syncFocusable = (disabled: boolean) => {
				const needsTabIndex = !disabled && !el.querySelector(FOCUSABLE)
				if (needsTabIndex) {
					if (!el.hasAttribute('tabindex')) {
						el.tabIndex = 0
						addedTabIndex = true
					}
					return
				}
				if (!addedTabIndex) return
				el.removeAttribute('tabindex')
				addedTabIndex = false
			}

			const syncSource = (args: TriggerArgs) => {
				if (args.disabled) {
					unbindTooltipSource(el)
					return
				}
				bindTooltipSource(el, {
					delay: args.delay,
					placement: args.placement,
					theme: args.theme,
					getText: () => args.text,
					hasContent: args.hasContent,
					owner: args.hasContent ? args.owner : undefined,
					pinned: args.open,
					panelClass: args.panelClass,
					interactive: args.interactive,
				})
			}

			const sync = (args: TriggerArgs) => {
				current = args
				syncSource(args)
				syncFocusable(args.disabled)
			}

			yield* Effect.acquireRelease(
				Effect.sync(() => {
					sync(first)
					const ac = new AbortController()
					const { signal } = ac
					el.addEventListener(
						'mouseenter',
						() => {
							syncSource(current)
							if (!current.disabled) tooltipEnter(el)
						},
						{ signal },
					)
					el.addEventListener('mouseleave', () => tooltipLeave(el), { signal })
					el.addEventListener(
						'focusin',
						() => {
							syncSource(current)
							if (!current.disabled) tooltipFocusIn(el)
						},
						{ signal },
					)
					el.addEventListener(
						'focusout',
						(event) => {
							if (event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) {
								return
							}
							tooltipFocusOut(el)
						},
						{ signal },
					)
					return ac
				}),
				(ac) =>
					Effect.sync(() => {
						unbindTooltipSource(el)
						ac.abort()
						if (addedTabIndex) {
							el.removeAttribute('tabindex')
							addedTabIndex = false
						}
					}),
			)
			yield* Stream.runForEach(changes, (next) => Effect.sync(() => sync(next)))
			return Component.noop
		}),
)

const FloatTooltipPanel = Mount.makeStream(
	'FloatTooltipPanel',
	{
		args: {
			reference: Schema.declare(
				(input: unknown): input is HTMLElement => input instanceof HTMLElement,
			),
			placement: FloatingPlacement,
			showArrow: Schema.Boolean,
		},
	},
	(floating: HTMLElement, first, changes) =>
		Stream.callback<typeof Message.Type>((queue) =>
			Effect.gen(function* () {
				const releaseTeleport = teleportNode(floating, 'body')
				yield* Effect.addFinalizer(() => Effect.sync(releaseTeleport))

				const follow = (
					reference: HTMLElement,
					placement: TooltipPlacement,
					showArrow: boolean,
				) => {
					const arrowEl = showArrow
						? floating.querySelector<HTMLElement>(':scope > .tooltip-arrow')
						: null
					return autoUpdate(reference, floating, () => {
						void computePosition(reference, floating, {
							placement,
							strategy: 'fixed',
							middleware: [
								offset(8),
								flip(),
								shift({ padding: 8 }),
								...(arrowEl ? [arrow({ element: arrowEl })] : []),
							],
						}).then(({ x, y, placement: resolved, middlewareData }) => {
							Queue.offerUnsafe(
								queue,
								Message.Positioned({
									x: roundByDPR(floating, x),
									y: roundByDPR(floating, y),
									placement: resolved,
									arrowX: middlewareData.arrow?.x ?? null,
									arrowY: middlewareData.arrow?.y ?? null,
								}),
							)
						})
					})
				}

				let stop = follow(first.reference, first.placement, first.showArrow)
				yield* Effect.addFinalizer(() => Effect.sync(() => stop()))
				yield* Stream.runForEach(changes, (next) =>
					Effect.sync(() => {
						stop()
						stop = follow(next.reference, next.placement, next.showArrow)
					}),
				).pipe(Effect.forkScoped)
			}),
		),
)

let nextOwnerId = 0

/**
 * Rich tooltip wrapper around a trigger (`default` slot) and floating content (`popper` slot, or
 * plain `text`). Shares timing, mutual exclusion and `dismissTooltip()` with `TooltipMount` via
 * `providers/tooltip.ts`. Pass `hasPopper: false` only if using `text` without a `popper` slot
 * (defaults to `true` when `text` is omitted).
 */
export const Tooltip = Html.component({
	name: 'Tooltip',
	props: Schema.Struct({
		delay: Schema.optional(Schema.Number),
		disabled: Schema.optional(Schema.Boolean),
		animated: Schema.optional(Schema.Boolean),
		showArrow: Schema.optional(Schema.Boolean),
		open: Schema.optional(Schema.Boolean),
		theme: Schema.optional(Schema.String),
		placement: Schema.optional(FloatingPlacement),
		text: Schema.optional(Schema.NullOr(Schema.String)),
		panelClass: Schema.optional(Schema.String),
		interactive: Schema.optional(Schema.Boolean),
		hasPopper: Schema.optional(Schema.Boolean),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		ownerId: Schema.String,
		...Position,
	}),
	message: Message,
	slots: ['default', 'popper'],
	reads: { tooltip: ActiveTooltip },
	restore: false,
}).make({
	init: ($) => ({
		ownerId: `tooltip-${++nextOwnerId}`,
		x: 0,
		y: 0,
		placement: $.props.placement ?? 'top',
		arrowX: null,
		arrowY: null,
	}),
	update: {
		Positioned: ($, { x, y, placement, arrowX, arrowY }) =>
			$.evolve({ x, y, placement, arrowX, arrowY }),
		EnteredPanel: ($) => $.run(EnterPanel.make({})),
		LeftPanel: ($) => $.run(LeavePanel.make({})),
	},
	view: (h, model) => {
		const {
			delay,
			disabled = false,
			animated = true,
			showArrow = true,
			open = false,
			theme = 'tooltip',
			placement = 'top',
			text = null,
			panelClass,
			interactive = false,
			class: triggerClass,
		} = h.props
		const hasContent = h.props.hasPopper ?? text === null
		const active = h.reads.tooltip
		const panelOpen =
			hasContent && !disabled && active.owner === model.ownerId && active.reference !== null
		const side = SIDES[sideOf(model.placement)]

		return h.div
			.attr(scoped, '')
			.class(triggerClass)
			.onMount(
				BindTooltipTrigger({
					owner: model.ownerId,
					disabled,
					...(delay !== undefined ? { delay } : {}),
					open,
					placement,
					theme,
					text,
					...(panelClass !== undefined ? { panelClass } : {}),
					interactive,
					hasContent,
				}),
			)
			.children(
				h.slots.default,
				hasContent &&
					Transition(h, {
						props: { name: 'tooltip', css: animated },
						view: (transition) =>
							transition.el(
								panelOpen &&
									active.reference !== null &&
									h.div
										.attr(scoped, '')
										.class(
											'v-popper__inner z-[100010] rounded-lg border border-solid border-surface-5 bg-surface-3 px-3 py-1.5 text-sm font-medium text-contrast card-shadow',
											`v-popper--theme-${theme}`,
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
										.onMount(
											FloatTooltipPanel({
												reference: active.reference,
												placement,
												showArrow,
											}),
										)
										.children(
											h.slots.popper,
											showArrow &&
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
													}),
										),
							),
					}),
			)
	},
})
