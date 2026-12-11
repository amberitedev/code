import {
	arrow as floatingArrow,
	autoUpdate,
	computePosition,
	flip as floatingFlip,
	offset,
	type Placement,
	shift,
} from '@floating-ui/dom'
import { Effect, Queue, Schema, Stream } from 'effect'
import { Mount, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { registerFloatingMenu } from '../../providers/floating-menu.ts'
import { DismissTooltip } from '../../providers/tooltip.ts'
import { teleportNode } from '../../teleport.ts'
import { Transition } from '../../transition.ts'
import { FloatingPlacement } from './Tooltip.ts'

const SIDES = {
	top: { origin: 'center bottom', arrow: 'bottom', rotate: 45 },
	right: { origin: 'left center', arrow: 'left', rotate: 135 },
	bottom: { origin: 'center top', arrow: 'top', rotate: 225 },
	left: { origin: 'right center', arrow: 'right', rotate: 315 },
} as const

const sideOf = (placement: string) => {
	const side = placement.split('-')[0]
	return side === 'top' || side === 'right' || side === 'left' ? side : 'bottom'
}

const keywordOrigin = (placement: string) => {
	const [s, align] = placement.split('-')
	const base = SIDES[sideOf(placement)].origin
	if ((s === 'top' || s === 'bottom') && (align === 'start' || align === 'end')) {
		return base.replace('center', align === 'end' ? 'right' : 'left')
	}
	return base
}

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
	expandOrigin: Schema.String,
}

const PanelEvent = UiSchema.TaggedEnum({
	Positioned: Position,
	RequestedClose: {},
})

const Message = UiSchema.TaggedEnum({
	ClickedTrigger: {},
	EnteredTrigger: {},
	LeftTrigger: {},
	FocusedInTrigger: {},
	FocusedOutTrigger: {},
	ClickedPanel: {},
	EnteredPanel: {},
	LeftPanel: {},
	FocusedInPanel: {},
	FocusedOutPanel: {},
	ShowDelayElapsed: {},
	HideDelayElapsed: {},
	ChangedOpenProp: { open: Schema.Boolean },
	PanelEvent: { event: PanelEvent },
})

export const FloatingMenuEvents = UiSchema.TaggedEnum({
	Open: {},
	Close: {},
})

const FloatMenuPanel = Mount.makeStream(
	'FloatMenuPanel',
	{
		args: {
			placement: FloatingPlacement,
			flip: Schema.Boolean,
			distance: Schema.Number,
			arrow: Schema.Boolean,
		},
	},
	(floating: HTMLElement, first, changes) =>
		Stream.callback<typeof PanelEvent.Type>((queue) =>
			Effect.gen(function* () {
				const trigger = floating.parentElement
				const doc = floating.ownerDocument
				const win = doc.defaultView
				const releaseTeleport = teleportNode(floating, 'body')
				yield* Effect.addFinalizer(() => Effect.sync(releaseTeleport))

				const requestClose = () => Queue.offerUnsafe(queue, PanelEvent.RequestedClose())
				const unregister = registerFloatingMenu(requestClose)
				const onDocumentClick = (event: MouseEvent) => {
					const target = event.target
					if (target instanceof Node && (trigger?.contains(target) || floating.contains(target))) {
						return
					}
					requestClose()
				}
				const onKeydown = (event: KeyboardEvent) => {
					if (event.key === 'Escape') requestClose()
				}
				doc.addEventListener('click', onDocumentClick)
				doc.addEventListener('keydown', onKeydown)
				win?.addEventListener('beforeunload', requestClose)
				yield* Effect.addFinalizer(() =>
					Effect.sync(() => {
						doc.removeEventListener('click', onDocumentClick)
						doc.removeEventListener('keydown', onKeydown)
						win?.removeEventListener('beforeunload', requestClose)
						unregister()
					}),
				)

				if (!trigger) return

				const follow = (args: {
					readonly placement: Placement
					readonly flip: boolean
					readonly distance: number
					readonly arrow: boolean
				}) => {
					const arrowEl = args.arrow
						? floating.querySelector<HTMLElement>(':scope > div > .tooltip-arrow')
						: null
					return autoUpdate(trigger, floating, () => {
						void computePosition(trigger, floating, {
							placement: args.placement,
							strategy: 'fixed',
							middleware: [
								offset(args.distance),
								...(args.flip ? [floatingFlip()] : []),
								shift({ padding: 8 }),
								...(arrowEl ? [floatingArrow({ element: arrowEl, padding: 12 })] : []),
							],
						}).then(({ x, y, placement: resolved, middlewareData }) => {
							const rect = trigger.getBoundingClientRect()
							const side = sideOf(resolved)
							const horizontal = side === 'left' || side === 'right'
							const originX = horizontal
								? (side === 'right' ? rect.right : rect.left) - x
								: rect.left + rect.width / 2 - x
							const originY = rect.top + rect.height / 2 - y
							Queue.offerUnsafe(
								queue,
								PanelEvent.Positioned({
									x: roundByDPR(floating, x),
									y: roundByDPR(floating, y),
									placement: resolved,
									arrowX: middlewareData.arrow?.x ?? null,
									arrowY: middlewareData.arrow?.y ?? null,
									expandOrigin: `${originX}px ${originY}px`,
								}),
							)
						})
					})
				}

				let stop = follow(first)
				yield* Effect.addFinalizer(() => Effect.sync(() => stop()))
				yield* Stream.runForEach(changes, (next) =>
					Effect.sync(() => {
						stop()
						stop = follow(next)
					}),
				).pipe(Effect.forkScoped)
			}),
		),
)

/**
 * Click- or hover-triggered floating popover anchored to its `default` slot, teleporting its
 * `popper` slot to `body` and positioning it with `@floating-ui/dom`.
 *
 * Pass `open` to control it from a parent (replaces the old `defineExpose({ show, hide })` and
 * `#popper="{ hide }"`), or omit `open` for uncontrolled operation. `dismissFloatingMenus()` also
 * closes any open `FloatingMenu`.
 */
export const FloatingMenu = Html.component({
	name: 'FloatingMenu',
	props: Schema.Struct({
		trigger: Schema.optional(Schema.Literals(['click', 'hover'])),
		showDelay: Schema.optional(Schema.Number),
		placement: Schema.optional(FloatingPlacement),
		flip: Schema.optional(Schema.Boolean),
		distance: Schema.optional(Schema.Number),
		theme: Schema.optional(Schema.String),
		disabled: Schema.optional(Schema.Boolean),
		bare: Schema.optional(Schema.Boolean),
		arrow: Schema.optional(Schema.Boolean),
		panelClass: Schema.optional(Schema.String),
		open: Schema.optional(Schema.Boolean),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		isOpen: Schema.Boolean,
		pending: Schema.Literals(['none', 'showing', 'hiding']),
		...Position,
	}),
	message: Message,
	events: FloatingMenuEvents,
	slots: ['default', 'popper'],
	restore: false,
}).make({
	init: ($) => {
		const placement = $.props.placement ?? 'bottom'
		return {
			isOpen: $.props.open ?? false,
			pending: 'none' as const,
			x: 0,
			y: 0,
			placement,
			arrowX: null,
			arrowY: null,
			expandOrigin: keywordOrigin(placement),
		}
	},
	update: ($, message) => {
		const hover = $.props.trigger === 'hover'
		const disabled = $.props.disabled ?? false
		const showDelay = $.props.showDelay ?? 0
		const placement = $.props.placement ?? 'bottom'

		const openMenu = () => {
			if (disabled) return $.evolve({ pending: 'none' })
			if ($.model.isOpen) return $.evolve({ pending: 'none' })
			return $.evolve({
				isOpen: true,
				pending: 'none',
				placement,
				expandOrigin: keywordOrigin(placement),
			})
				.run(DismissTooltip.make({}))
				.emit(FloatingMenuEvents.Open())
		}

		const closeMenu = () => {
			if (!$.model.isOpen) return $.evolve({ pending: 'none' })
			return $.evolve({ isOpen: false, pending: 'none' }).emit(FloatingMenuEvents.Close())
		}

		const scheduleHide = () =>
			$.model.isOpen ? $.evolve({ pending: 'hiding' }) : $.evolve({ pending: 'none' })

		return Message.match(message, {
			ClickedTrigger: () =>
				hover || disabled ? $.model : $.model.isOpen ? closeMenu() : openMenu(),
			EnteredTrigger: () =>
				!hover || disabled
					? $.model
					: showDelay <= 0 || $.model.isOpen
						? openMenu()
						: $.evolve({ pending: 'showing' }),
			LeftTrigger: () => (hover ? scheduleHide() : $.model),
			FocusedInTrigger: () => (hover ? openMenu() : $.model),
			FocusedOutTrigger: () => (hover ? scheduleHide() : $.model),
			ClickedPanel: () => $.model,
			EnteredPanel: () => (hover ? openMenu() : $.model),
			LeftPanel: () => (hover ? scheduleHide() : $.model),
			FocusedInPanel: () => (hover ? openMenu() : $.model),
			FocusedOutPanel: () => (hover ? scheduleHide() : $.model),
			ShowDelayElapsed: () => ($.model.pending === 'showing' ? openMenu() : $.model),
			HideDelayElapsed: () => ($.model.pending === 'hiding' ? closeMenu() : $.model),
			ChangedOpenProp: ({ open }) => (open ? openMenu() : closeMenu()),
			PanelEvent: ({ event }) =>
				PanelEvent.match(event, {
					Positioned: ({ x, y, placement, arrowX, arrowY, expandOrigin }) =>
						$.evolve({ x, y, placement, arrowX, arrowY, expandOrigin }),
					RequestedClose: () => closeMenu(),
				}),
		})
	},
	subscriptions: ({ model, props }) => [
		props.open !== undefined &&
			Subscription.make('open', props.open, (open) =>
				Stream.make(Message.ChangedOpenProp({ open })),
			),
		model.pending === 'showing' &&
			Subscription.make('show-delay', props.showDelay ?? 0, (ms) =>
				Stream.fromEffect(Effect.sleep(`${ms} millis`).pipe(Effect.as(Message.ShowDelayElapsed()))),
			),
		model.pending === 'hiding' &&
			Subscription.make(
				'hide-delay',
				Stream.fromEffect(Effect.sleep('80 millis').pipe(Effect.as(Message.HideDelayElapsed()))),
			),
	],
	view: (h, model) => {
		const {
			trigger = 'click',
			placement = 'bottom',
			flip = true,
			distance = 8,
			theme = 'dropdown',
			bare = false,
			arrow = true,
			panelClass,
			class: triggerClass,
		} = h.props
		const hover = trigger === 'hover'
		const side = sideOf(model.placement)
		const horizontal = side === 'left' || side === 'right'
		const arrowSide = SIDES[side]

		const panelBase = h.div
			.class('isolate z-[100000] overflow-visible', `v-popper--theme-${theme}`)
			.style({
				position: 'fixed',
				left: `${model.x}px`,
				top: `${model.y}px`,
				transformOrigin: model.expandOrigin,
				'--floating-expand-origin': model.expandOrigin,
				...(horizontal ? { '--floating-expand-x': '0.3', '--floating-expand-y': '0.8' } : {}),
			})
			.attr('data-popper-placement', model.placement)
			.on('click', Message.ClickedPanel())
			.onMount(
				FloatMenuPanel({ placement, flip, distance, arrow }).pipe(
					Mount.map((event) => Message.PanelEvent({ event })),
				),
			)
			.children(
				h.div
					.class(
						'relative overflow-visible',
						!bare && 'v-popper__inner text-sm font-medium text-contrast',
						panelClass,
					)
					.children(
						h.div.class('overflow-y-auto').children(h.slots.popper),
						arrow &&
							h.div
								.class(
									'tooltip-arrow pointer-events-none absolute z-10 size-2 border-b border-r border-0 border-solid border-surface-5 bg-surface-3',
								)
								.style({
									left: model.arrowX !== null ? `${model.arrowX}px` : undefined,
									top: model.arrowY !== null ? `${model.arrowY}px` : undefined,
									[arrowSide.arrow]: '-5px',
									transform: `rotate(${arrowSide.rotate}deg)`,
								}),
					),
			)

		const panel = hover
			? panelBase
					.on('pointerenter', Message.EnteredPanel())
					.on('pointerleave', Message.LeftPanel())
					.on('focusin', Message.FocusedInPanel())
					.on('focusout', Message.FocusedOutPanel())
			: panelBase

		const triggerBase = h.div
			.class('relative inline-flex', `v-popper--theme-${theme}`, triggerClass)
			.children(
				h.slots.default,
				Transition(h, {
					props: { name: 'floating-expand' },
					view: (transition) => transition.el(model.isOpen && panel),
				}),
			)

		return hover
			? triggerBase
					.on('pointerenter', Message.EnteredTrigger())
					.on('pointerleave', Message.LeftTrigger())
					.on('focusin', Message.FocusedInTrigger())
					.on('focusout', Message.FocusedOutTrigger())
			: triggerBase.on('click', Message.ClickedTrigger())
	},
})
