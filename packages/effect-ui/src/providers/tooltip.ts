import type { Placement } from '@floating-ui/dom'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as FiberHandle from 'effect/FiberHandle'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as SubscriptionRef from 'effect/SubscriptionRef'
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

const TooltipStateSchema = Schema.declare(
	(input: unknown): input is TooltipState => typeof input === 'object' && input !== null,
)
const ActiveTooltipMessage = UiSchema.TaggedEnum({ Changed: { state: TooltipStateSchema } })

/**
 * The page's one tooltip, as the old module's `activeTooltip` ref, and what elements do to it from
 * their own DOM events. The App provides one for the whole page.
 */
export class Tooltips extends Context.Service<
	Tooltips,
	{
		readonly active: SubscriptionRef.SubscriptionRef<TooltipState>
		/** Shows what `el` sets, replacing what it set before. */
		readonly bind: (el: HTMLElement, source: TooltipSource) => Effect.Effect<void>
		readonly unbind: (el: HTMLElement) => Effect.Effect<void>
		readonly enter: (el: HTMLElement) => Effect.Effect<void>
		readonly leave: (el: HTMLElement) => Effect.Effect<void>
		readonly focusIn: (el: HTMLElement) => Effect.Effect<void>
		readonly focusOut: (el: HTMLElement) => Effect.Effect<void>
		/** The pointer entered an interactive panel, which keeps it open. */
		readonly panelEnter: Effect.Effect<void>
		readonly panelLeave: Effect.Effect<void>
		/** Closes the tooltip now, as opening a menu or a modal does. */
		readonly dismiss: Effect.Effect<void>
	}
>()('@amberite/effect-ui/providers/tooltip/Tooltips') {
	static readonly layer = Layer.effect(
		Tooltips,
		Effect.gen(function* () {
			const active = yield* SubscriptionRef.make(CLOSED)
			const showTimer = yield* FiberHandle.make()
			const hideTimer = yield* FiberHandle.make()
			const sources = new WeakMap<HTMLElement, TooltipSource>()
			let pending: HTMLElement | undefined
			let hovered: HTMLElement | undefined
			let focused: HTMLElement | undefined
			let panelHovered = false
			let lastOpen = 0

			// Per-event work: the element's own handler names what happened, so these add no spans.
			const shown = Effect.map(SubscriptionRef.get(active), (state) => state.reference)

			const stopShow = Effect.suspend(() => {
				pending = undefined
				return FiberHandle.clear(showTimer)
			})
			const stopHide = FiberHandle.clear(hideTimer)

			const clear = Effect.suspend(() => {
				panelHovered = false
				return SubscriptionRef.set(active, CLOSED)
			})

			const hasTooltipContent = (el: HTMLElement) => {
				const source = sources.get(el)
				return !!(source?.getText() || source?.hasContent)
			}

			const open = Effect.fnUntraced(function* (el: HTMLElement) {
				const source = sources.get(el)
				pending = undefined
				const text = source?.getText() ?? null
				const hasContent = !!source?.hasContent
				const reference = yield* shown
				if (!text && !hasContent) {
					if (reference === el) yield* clear
					return
				}
				if (reference !== el) panelHovered = false
				yield* SubscriptionRef.set(active, {
					reference: el,
					text,
					placement: source?.placement ?? 'top',
					theme: source?.theme ?? 'tooltip',
					panelClass: source?.panelClass,
					interactive: !!source?.interactive,
					owner: hasContent ? (source?.owner ?? null) : null,
				})
				lastOpen = yield* Clock.currentTimeMillis
			})

			const show = Effect.fnUntraced(function* (immediate: boolean) {
				const el = focused ?? hovered
				if (!el || !hasTooltipContent(el)) return
				yield* stopShow
				yield* stopHide
				const delay = sources.get(el)?.delay ?? SHOW_DELAY
				const now = yield* Clock.currentTimeMillis
				if (immediate || (yield* shown) || now - lastOpen <= delay) return yield* open(el)
				pending = el
				yield* FiberHandle.run(showTimer, Effect.delay(open(el), delay))
			})

			const hide = Effect.fnUntraced(function* (el: HTMLElement, immediate: boolean) {
				if (sources.get(el)?.pinned) return
				if (focused ?? hovered) return yield* show(true)
				const reference = yield* shown
				if (panelHovered && reference === el) return
				if (pending === el) yield* stopShow
				if (reference !== el) return
				yield* stopHide
				if (immediate) return yield* clear
				yield* FiberHandle.run(
					hideTimer,
					Effect.gen(function* () {
						if ((focused ?? hovered) || panelHovered || sources.get(el)?.pinned) return
						if ((yield* shown) !== el) return
						yield* clear
					}).pipe(Effect.delay(HIDE_DELAY)),
				)
			})

			const isFocusVisible = (el: HTMLElement) => {
				const focusedElement = el.ownerDocument.activeElement
				if (!(focusedElement instanceof Element) || !el.contains(focusedElement)) return false
				return focusedElement.matches(':focus-visible')
			}

			return Tooltips.of({
				active,
				bind: Effect.fnUntraced(function* (el, source) {
					const wasPinned = sources.get(el)?.pinned
					sources.set(el, source)
					if (source.pinned || (yield* shown) === el) yield* open(el)
					if (wasPinned && !source.pinned) yield* hide(el, true)
				}),
				unbind: Effect.fnUntraced(function* (el) {
					sources.delete(el)
					if (pending === el) yield* stopShow
					if (hovered === el) hovered = undefined
					if (focused === el) focused = undefined
					if ((yield* shown) === el) {
						yield* stopHide
						yield* clear
					}
				}),
				enter: Effect.fnUntraced(function* (el) {
					if (!hasTooltipContent(el)) return
					hovered = el
					yield* show(false)
				}),
				leave: Effect.fnUntraced(function* (el) {
					if (hovered === el) hovered = undefined
					if (focused === el && !isFocusVisible(el)) focused = undefined
					yield* hide(el, false)
				}),
				focusIn: Effect.fnUntraced(function* (el) {
					if (!isFocusVisible(el) || !hasTooltipContent(el)) return
					focused = el
					yield* show(true)
				}),
				focusOut: Effect.fnUntraced(function* (el) {
					if (focused === el) focused = undefined
					yield* hide(el, true)
				}),
				panelEnter: Effect.gen(function* () {
					if (!(yield* SubscriptionRef.get(active)).interactive) return
					panelHovered = true
					yield* stopHide
				}),
				panelLeave: Effect.gen(function* () {
					if (!panelHovered) return
					panelHovered = false
					const el = yield* shown
					if (el) yield* hide(el, false)
				}),
				dismiss: Effect.gen(function* () {
					yield* stopShow
					yield* stopHide
					hovered = undefined
					focused = undefined
					lastOpen = 0
					yield* clear
				}),
			})
		}),
	)
}

type TooltipEvent = { readonly type: 'enter' | 'leave' | 'focusIn' | 'focusOut' }

/**
 * Runs `el`'s hover and focus through the page's tooltip for as long as the scope lasts, in the
 * order they happen. `allowed` runs first on enter and focus, and says whether to show.
 */
export const followTooltipEvents = Effect.fnUntraced(function* (
	el: HTMLElement,
	allowed: Effect.Effect<boolean> = Effect.succeed(true),
) {
	const tooltips = yield* Tooltips
	const events = (type: string, as: TooltipEvent['type']) =>
		Stream.map(Stream.fromEventListener<FocusEvent>(el, type), (event) => ({ event, type: as }))
	yield* Stream.mergeAll(
		[
			events('mouseenter', 'enter'),
			events('mouseleave', 'leave'),
			events('focusin', 'focusIn'),
			// Focus that moves within the element does not leave it.
			Stream.filter(
				events('focusout', 'focusOut'),
				({ event }) => !(event.relatedTarget instanceof Node && el.contains(event.relatedTarget)),
			),
		],
		{ concurrency: 'unbounded' },
	).pipe(
		Stream.runForEach(({ type }) =>
			type === 'leave'
				? tooltips.leave(el)
				: type === 'focusOut'
					? tooltips.focusOut(el)
					: Effect.flatMap(allowed, (ok) =>
							ok ? (type === 'enter' ? tooltips.enter(el) : tooltips.focusIn(el)) : Effect.void,
						),
		),
		Effect.forkScoped({ startImmediately: true }),
	)
})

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
	init: () => CLOSED,
	update: (_, { state }) => state,
	subscriptions: () => [
		Subscription.make('active', null, () =>
			Stream.unwrap(
				Effect.map(Tooltips, ({ active }) =>
					Stream.map(SubscriptionRef.changes(active), (state) =>
						ActiveTooltipMessage.Changed({ state }),
					),
				),
			),
		),
	],
	parts: () => ({}),
})

/** Closes the tooltip from an `update`, as a component that opens a menu does. */
export class DismissTooltip extends Command.Service<DismissTooltip>()('DismissTooltip') {
	static readonly layer = this.toLayer(Effect.map(Tooltips, (tooltips) => () => tooltips.dismiss))
}

/** The pointer entered or left the tooltip's own panel. */
export class TooltipPanel extends Command.Service<TooltipPanel>()('TooltipPanel', {
	args: { entered: Schema.Boolean },
}) {
	static readonly layer = this.toLayer(
		Effect.map(Tooltips, (tooltips) => ({ entered }) =>
			entered ? tooltips.panelEnter : tooltips.panelLeave,
		),
	)
}

/** The placements `v-tooltip` took as modifiers (`v-tooltip.bottom`). */
export const TooltipSide = Schema.Literals(['top', 'right', 'bottom', 'left'])
