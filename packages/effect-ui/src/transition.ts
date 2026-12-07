/**
 * Vue 3's `<Transition>` and `<TransitionGroup>` for Effect UI, with Vue's class order and frame
 * timing, so the parity harness sees the same transitions start in the same frames.
 *
 * Vue's sequence (runtime-dom `Transition.ts`, `TransitionGroup.ts`, runtime-core `BaseTransition.ts`),
 * which the DOM half of this file copies:
 *
 * - Enter: `-enter-from` and `-enter-active` go on in the patch that inserts the element, before
 *   any style is computed. Post-flush, in the same task, `nextFrame` (two `requestAnimationFrame`s)
 *   swaps `-enter-from` for `-enter-to` and starts `whenTransitionEnds`.
 * - `whenTransitionEnds` reads the computed `transition-*`/`animation-*` delays and durations, takes
 *   the longer kind, and resolves on that many `transitionend`/`animationend` events targeting the
 *   element, or after a `setTimeout` of the longest delay + duration + 1ms. No duration resolves
 *   at once. An explicit `duration` replaces all of it with one `setTimeout`. A newer call on the
 *   same element makes an older one stale. Resolving removes `-enter-to` and `-enter-active`.
 * - Leave: the patch that drops the element cancels a pending enter (removes `-enter-to` and
 *   `-enter-active`, but not `-enter-from`: a pending `nextFrame` still swaps it later), adds
 *   `-leave-from`, forces a reflow, adds `-leave-active` (reflow last if the enter was cancelled),
 *   then `nextFrame` swaps to `-leave-to` and waits as above. The element stays in the DOM until
 *   then: the vdom forgets it, the node is removed when the leave resolves, then `after-leave`.
 * - The same key entering while it leaves removes the leaving element at once (`after-leave` runs).
 * - Only after the `<Transition>` mounted: children present at its mount don't enter unless
 *   `appear` (same classes by default). A `<Transition>` that unmounts removes children at once.
 * - `mode="out-in"`: swapping one element for another renders nothing until the old one's leave
 *   ends, then mounts the new one, which enters.
 * - `<TransitionGroup>`: each render records the children's `offsetLeft`/`offsetTop`; after the
 *   patch, if the move class transitions `transform`, it ends pending moves and enters
 *   (`after-enter` runs early), translates each moved child back with `transition-duration: 0s`,
 *   forces a reflow, then adds the move class and clears the transform. `transitionend` on
 *   `transform` removes the move class.
 *
 * Effect UI drops a node from the DOM when the view drops it, so the leaving half works like Vue's
 * renderer does: the element's parent keeps a node the view dropped while it leaves, and removes
 * it after. Each `Transition` instance is an owner that knows when it mounted and unmounted.
 */
import { Effect, Queue, Schema, Stream } from 'effect'
import { Command, Component, Mount, UiSchema, View } from 'effect/ui'
import { Html } from 'effect/ui/html'

/** A JavaScript hook, as Vue's `@enter`/`@leave` with `:css="false"`: call `done` when finished. */
export type TransitionHook = (element: Element, done: () => void) => void

const Hook = Schema.declare((u: unknown): u is TransitionHook => typeof u === 'function')

const Duration = Schema.Union([
	Schema.Number,
	Schema.Struct({ enter: Schema.Number, leave: Schema.Number }),
])

// The `<Transition>` props the old app uses.
const options = {
	name: Schema.optional(Schema.String),
	css: Schema.optional(Schema.Boolean),
	duration: Schema.optional(Duration),
	appear: Schema.optional(Schema.Boolean),
	enterFromClass: Schema.optional(Schema.String),
	enterActiveClass: Schema.optional(Schema.String),
	enterToClass: Schema.optional(Schema.String),
	leaveFromClass: Schema.optional(Schema.String),
	leaveActiveClass: Schema.optional(Schema.String),
	leaveToClass: Schema.optional(Schema.String),
	onEnter: Schema.optional(Hook),
	onLeave: Schema.optional(Hook),
}

const TransitionProps = Schema.Struct({
	...options,
	mode: Schema.optional(Schema.Literal('out-in')),
})

const TransitionGroupProps = Schema.Struct({
	...options,
	moveClass: Schema.optional(Schema.String),
})

const TrackArgs = Schema.Struct({
	...options,
	mode: Schema.optional(Schema.Literal('out-in')),
	moveClass: Schema.optional(Schema.String),
	owner: Schema.NullOr(Schema.String),
	key: Schema.String,
})

type Options = typeof TrackArgs.Type

const TransitionMessage = UiSchema.TaggedEnum({
	Started: { owner: Schema.String },
	Entered: { key: Schema.String },
	Left: { key: Schema.String },
})

/** `after-enter` and `after-leave`, with the key of the element (`""` when it has none). */
export const TransitionEvents = UiSchema.TaggedEnum({
	AfterEnter: { key: Schema.String },
	AfterLeave: { key: Schema.String },
})

type Message = typeof TransitionMessage.Type

// ---------------------------------------------------------------------------------------------
// Vue's DOM half. Names follow runtime-dom so the two read side by side.

interface Position {
	readonly left: number
	readonly top: number
}

interface Owner {
	readonly id: string
	readonly group: boolean
	closed: boolean
	readonly send: (message: Message) => void
	/** Rendered children, not leaving: the group's `prevChildren`. */
	readonly present: Set<Element>
	/** Leaving children by key: Vue's `leavingVNodes`. */
	readonly leaving: Map<string, Element>
	/** out-in: a leave that started this flush, which an element mounting now waits for. */
	starting: Element | undefined
	/** out-in: the leave new elements wait for, and the one waiting, hidden. */
	blocking: Element | undefined
	held: Element | undefined
	/** Group: positions recorded at the last render, moved after its patch. */
	positions: Map<Element, Position> | undefined
}

interface Tracked {
	options: Options
	owner: Owner | undefined
	enterCb: ((cancelled?: boolean) => void) | undefined
	leaveCb: ((cancelled?: boolean) => void) | undefined
	moveCb: ((event?: Event) => void) | undefined
	isLeaving: boolean
	enterCancelled: boolean
	endId: number
}

const owners = new Map<string, Owner>()
const tracked = new WeakMap<Element, Tracked>()
let ownerCount = 0
let endId = 0

interface Classes {
	readonly enterFrom: string
	readonly enterActive: string
	readonly enterTo: string
	readonly leaveFrom: string
	readonly leaveActive: string
	readonly leaveTo: string
}

const classesOf = (options: Options): Classes => {
	const name = options.name ?? 'v'
	return {
		enterFrom: options.enterFromClass ?? `${name}-enter-from`,
		enterActive: options.enterActiveClass ?? `${name}-enter-active`,
		enterTo: options.enterToClass ?? `${name}-enter-to`,
		leaveFrom: options.leaveFromClass ?? `${name}-leave-from`,
		leaveActive: options.leaveActiveClass ?? `${name}-leave-active`,
		leaveTo: options.leaveToClass ?? `${name}-leave-to`,
	}
}

const durationOf = (options: Options, phase: 'enter' | 'leave'): number | undefined => {
	const duration = options.duration
	return duration === undefined || typeof duration === 'number' ? duration : duration[phase]
}

// Vue's `_vtc`: the transition classes on an element. Vue writes them into every class patch; here
// the renderer rewrites `class` without them, so an observer puts them back before the next style.
const vtc = new WeakMap<
	Element,
	{ readonly classes: Set<string>; readonly guard: MutationObserver }
>()

const tokens = (cls: string): Array<string> => cls.split(/\s+/).filter((c) => c !== '')

const restoreTransitionClasses = (el: Element): void => {
	const entry = vtc.get(el)
	if (entry === undefined) return
	for (const cls of entry.classes) {
		for (const c of tokens(cls)) if (!el.classList.contains(c)) el.classList.add(c)
	}
}

const addTransitionClass = (el: Element, cls: string): void => {
	for (const c of tokens(cls)) el.classList.add(c)
	let entry = vtc.get(el)
	if (entry === undefined) {
		const guard = new MutationObserver(() => restoreTransitionClasses(el))
		guard.observe(el, { attributes: true, attributeFilter: ['class'] })
		vtc.set(el, (entry = { classes: new Set(), guard }))
	}
	entry.classes.add(cls)
}

const removeTransitionClass = (el: Element, cls: string): void => {
	for (const c of tokens(cls)) el.classList.remove(c)
	const entry = vtc.get(el)
	if (entry === undefined) return
	entry.classes.delete(cls)
	if (entry.classes.size === 0) {
		entry.guard.disconnect()
		vtc.delete(el)
	}
}

const nextFrame = (cb: () => void): void => {
	requestAnimationFrame(() => {
		requestAnimationFrame(cb)
	})
}

const forceReflow = (el: Element): number => el.ownerDocument.body.offsetHeight

const toMs = (s: string): number =>
	s === 'auto' ? 0 : Number(s.slice(0, -1).replace(',', '.')) * 1000

const getTimeout = (delays: Array<string>, durations: Array<string>): number => {
	while (delays.length < durations.length) delays = delays.concat(delays)
	return Math.max(...durations.map((d, i) => toMs(d) + toMs(delays[i] ?? '0s')))
}

const getTransitionInfo = (el: Element) => {
	const styles = window.getComputedStyle(el)
	const list = (value: string) => (value || '').split(', ')
	const transitionDurations = list(styles.transitionDuration)
	const transitionTimeout = getTimeout(list(styles.transitionDelay), transitionDurations)
	const animationDurations = list(styles.animationDuration)
	const animationTimeout = getTimeout(list(styles.animationDelay), animationDurations)
	const timeout = Math.max(transitionTimeout, animationTimeout)
	const type =
		timeout > 0 ? (transitionTimeout > animationTimeout ? 'transition' : 'animation') : null
	const propCount =
		type === null
			? 0
			: type === 'transition'
				? transitionDurations.length
				: animationDurations.length
	const hasTransform =
		type === 'transition' &&
		/\b(?:transform|all)(?:,|$)/.test(list(styles.transitionProperty).toString())
	return { type, timeout, propCount, hasTransform }
}

const whenTransitionEnds = (
	el: Element,
	state: Tracked,
	explicitTimeout: number | undefined,
	resolve: () => void,
): void => {
	const id = (state.endId = ++endId)
	const resolveIfNotStale = () => {
		if (id === state.endId) resolve()
	}
	if (explicitTimeout !== undefined) {
		setTimeout(resolveIfNotStale, explicitTimeout)
		return
	}
	const { type, timeout, propCount } = getTransitionInfo(el)
	if (type === null) return resolve()
	const endEvent = `${type}end`
	let ended = 0
	const end = () => {
		el.removeEventListener(endEvent, onEnd)
		resolveIfNotStale()
	}
	const onEnd = (event: Event) => {
		if (event.target === el && ++ended >= propCount) end()
	}
	setTimeout(() => {
		if (ended < propCount) end()
	}, timeout + 1)
	el.addEventListener(endEvent, onEnd)
}

// A hook that takes `done` decides when it's done; one that doesn't is done when it returns.
const explicit = (hook: TransitionHook | undefined): boolean =>
	hook !== undefined && hook.length > 1

// Vue's `beforeEnter`: before the element's first style.
const beforeEnter = (el: Element, state: Tracked): void => {
	const owner = state.owner
	const leaving = owner?.leaving.get(state.options.key)
	if (leaving !== undefined && leaving !== el) tracked.get(leaving)?.leaveCb?.()
	if (state.options.css === false) return
	const classes = classesOf(state.options)
	addTransitionClass(el, classes.enterFrom)
	addTransitionClass(el, classes.enterActive)
}

// Vue's `enter`: post-flush, same task as `beforeEnter`.
const enter = (el: Element, state: Tracked): void => {
	const { options } = state
	const classes = classesOf(options)
	let called = false
	const done = (state.enterCb = (cancelled?: boolean) => {
		if (called) return
		called = true
		if (cancelled === true) {
			if (options.css !== false) finishEnter(el, state, classes, true)
		} else state.owner?.send(TransitionMessage.Entered({ key: options.key }))
		state.enterCb = undefined
	})
	const hook = options.onEnter
	if (options.css === false) {
		if (hook === undefined) return done()
		hook(el, done)
		if (!explicit(hook)) done()
		return
	}
	const resolve = () => finishEnter(el, state, classes, false, done)
	hook?.(el, resolve)
	nextFrame(() => {
		removeTransitionClass(el, classes.enterFrom)
		addTransitionClass(el, classes.enterTo)
		if (!explicit(hook)) whenTransitionEnds(el, state, durationOf(options, 'enter'), resolve)
	})
}

const finishEnter = (
	el: Element,
	state: Tracked,
	classes: Classes,
	cancelled: boolean,
	done?: () => void,
): void => {
	state.enterCancelled = cancelled
	removeTransitionClass(el, classes.enterTo)
	removeTransitionClass(el, classes.enterActive)
	done?.()
}

// Vue's `leave`, from the patch that dropped the element. `remove` takes the node out.
const leave = (el: Element, state: Tracked, remove: () => void): void => {
	state.enterCb?.(true)
	const { options, owner } = state
	if (owner === undefined || owner.closed) return remove()
	const key = options.key
	let called = false
	const done = (state.leaveCb = (cancelled?: boolean) => {
		if (called) return
		called = true
		remove()
		if (cancelled !== true) owner.send(TransitionMessage.Left({ key }))
		state.leaveCb = undefined
		if (owner.leaving.get(key) === el) owner.leaving.delete(key)
	})
	owner.leaving.set(key, el)
	if (options.mode === 'out-in') {
		owner.starting = el
		queueMicrotask(() => {
			if (owner.starting === el) owner.starting = undefined
		})
	}
	const hook = options.onLeave
	if (options.css === false) {
		if (hook === undefined) return done()
		hook(el, done)
		if (!explicit(hook)) done()
		return
	}
	const classes = classesOf(options)
	state.isLeaving = true
	const resolve = () => {
		state.isLeaving = false
		removeTransitionClass(el, classes.leaveFrom)
		removeTransitionClass(el, classes.leaveTo)
		removeTransitionClass(el, classes.leaveActive)
		done()
	}
	addTransitionClass(el, classes.leaveFrom)
	if (!state.enterCancelled) {
		forceReflow(el)
		addTransitionClass(el, classes.leaveActive)
	} else {
		addTransitionClass(el, classes.leaveActive)
		forceReflow(el)
	}
	nextFrame(() => {
		if (!state.isLeaving) return
		removeTransitionClass(el, classes.leaveFrom)
		addTransitionClass(el, classes.leaveTo)
		if (!explicit(hook)) whenTransitionEnds(el, state, durationOf(options, 'leave'), resolve)
	})
	hook?.(el, resolve)
}

// Where Vue's renderer calls `transition.leave`: the parent of a tracked element keeps the node
// the view dropped and removes it when its leave ends. The renderer empties a parent whose
// children all go with one `textContent` write, so that write is kept too.
const kept = new WeakSet<Node>()

const removeNode = (parent: Node, child: Node): void => {
	Node.prototype.removeChild.call(parent, child)
}

// Takes the node out, unless a leave keeps it.
const drop = (parent: Node, child: Node): void => {
	const state = child instanceof Element ? tracked.get(child) : undefined
	if (state === undefined || !(child instanceof Element)) return removeNode(parent, child)
	// Already leaving, as when the parent is emptied: its leave removes it.
	if (state.leaveCb !== undefined) return
	const owner = state.owner
	owner?.present.delete(child)
	if (owner !== undefined && owner.held === child) {
		// Never shown: an out-in swap replaced it while it waited.
		owner.held = undefined
		return removeNode(parent, child)
	}
	// Inserted before the element it replaces: Vue's goes after.
	if (owner !== undefined && !owner.group) {
		for (const shown of owner.present) {
			if (shown.parentNode !== parent) continue
			if (shown.compareDocumentPosition(child) & Node.DOCUMENT_POSITION_FOLLOWING) {
				parent.insertBefore(shown, child.nextSibling)
			}
		}
	}
	leave(child, state, () => {
		if (child.parentNode === parent) removeNode(parent, child)
		if (owner !== undefined && owner.blocking === child) release(owner)
	})
}

const keep = (parent: Node): void => {
	if (kept.has(parent)) return
	kept.add(parent)
	const text = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')
	Object.defineProperties(parent, {
		removeChild: {
			configurable: true,
			value: <T extends Node>(child: T): T => {
				drop(parent, child)
				return child
			},
		},
		textContent: {
			configurable: true,
			get: () => text?.get?.call(parent),
			set: (value: string | null) => {
				for (const child of Array.from(parent.childNodes)) drop(parent, child)
				if (value) parent.appendChild(parent.ownerDocument!.createTextNode(value))
			},
		},
	})
}

const hide = (el: Element, hidden: boolean): void => {
	if (!(el instanceof HTMLElement)) return
	if (hidden) el.style.setProperty('display', 'none', 'important')
	else el.style.removeProperty('display')
}

// out-in: the element that waited mounts now that the leave before it ended.
const release = (owner: Owner): void => {
	owner.blocking = undefined
	const el = owner.held
	owner.held = undefined
	const state = el && tracked.get(el)
	if (el === undefined || state === undefined) return
	hide(el, false)
	beforeEnter(el, state)
	enter(el, state)
}

const ownerOf = (id: string | null): Owner | undefined => (id === null ? undefined : owners.get(id))

// Vue mounts a `<Transition>`'s new element after the ones leaving its place, where Effect UI
// inserts it before them. Only the new element moves: it was inserted in this flush.
const afterLeaving = (el: Element, owner: Owner): void => {
	let next = el.nextSibling
	let past = false
	while (next !== null) {
		const state = next instanceof Element ? tracked.get(next) : undefined
		if (state?.owner === owner && state.leaveCb !== undefined) past = true
		else if (!(next instanceof Text && next.data === '')) break
		next = next.nextSibling
	}
	if (past) el.parentNode?.insertBefore(el, next)
}

// A tracked element was committed. Before its owner's first message, it's in the owner's first
// render, which doesn't enter unless `appear`.
const start = (el: Element, options: Options): void => {
	const owner = ownerOf(options.owner)
	const state: Tracked = {
		options,
		owner,
		enterCb: undefined,
		leaveCb: undefined,
		moveCb: undefined,
		isLeaving: false,
		enterCancelled: false,
		endId: 0,
	}
	tracked.set(el, state)
	if (el.parentNode !== null) keep(el.parentNode)
	if (owner === undefined) {
		if (options.appear === true) {
			beforeEnter(el, state)
			enter(el, state)
		}
		return
	}
	owner.present.add(el)
	if (!owner.group) afterLeaving(el, owner)
	const blocking = owner.blocking ?? owner.starting
	if (blocking !== undefined) {
		// out-in: Vue renders nothing in this element's place until the leave ends.
		owner.blocking = blocking
		owner.held = el
		hide(el, true)
		return
	}
	beforeEnter(el, state)
	enter(el, state)
}

const follow = (el: Element, options: Options): void => {
	const state = tracked.get(el)
	if (state === undefined) return
	state.options = options
	if (state.owner === undefined && options.owner !== null) {
		state.owner = ownerOf(options.owner)
		if (!state.isLeaving) state.owner?.present.add(el)
	}
}

// ---------------------------------------------------------------------------------------------
// TransitionGroup moves.

const moveClassOf = (options: Options): string => options.moveClass ?? `${options.name ?? 'v'}-move`

const positionOf = (el: Element): Position =>
	el instanceof HTMLElement ? { left: el.offsetLeft, top: el.offsetTop } : { left: 0, top: 0 }

// Vue records these in TransitionGroup's render, before the patch, and moves after it.
const recordPositions = (owner: Owner): void => {
	if (owner.present.size === 0 || owner.positions !== undefined) return
	const positions = new Map<Element, Position>()
	for (const el of owner.present) positions.set(el, positionOf(el))
	owner.positions = positions
	queueMicrotask(() => move(owner))
}

const hasCSSTransform = (el: Element, root: Node, moveClass: string): boolean => {
	const clone = el.cloneNode() as Element
	const entry = vtc.get(el)
	if (entry !== undefined) {
		for (const cls of entry.classes) for (const c of tokens(cls)) clone.classList.remove(c)
	}
	for (const c of tokens(moveClass)) clone.classList.add(c)
	if (clone instanceof HTMLElement) clone.style.display = 'none'
	root.appendChild(clone)
	const { hasTransform } = getTransitionInfo(clone)
	removeNode(root, clone)
	return hasTransform
}

const move = (owner: Owner): void => {
	const positions = owner.positions
	owner.positions = undefined
	if (positions === undefined || positions.size === 0) return
	const children = Array.from(positions.keys())
	const first = children[0]!
	const options = tracked.get(first)?.options
	if (options === undefined || first.parentNode === null) return
	const moveClass = moveClassOf(options)
	if (!hasCSSTransform(first, first.parentNode, moveClass)) return
	for (const el of children) {
		const state = tracked.get(el)
		state?.moveCb?.()
		state?.enterCb?.()
	}
	const moved = children.filter((el) => {
		const was = positions.get(el)!
		const now = positionOf(el)
		const dx = was.left - now.left
		const dy = was.top - now.top
		if ((dx === 0 && dy === 0) || !(el instanceof HTMLElement)) return false
		el.style.transform = `translate(${dx}px,${dy}px)`
		el.style.transitionDuration = '0s'
		return true
	})
	forceReflow(first)
	for (const el of moved) {
		const state = tracked.get(el)
		if (state === undefined || !(el instanceof HTMLElement)) continue
		addTransitionClass(el, moveClass)
		el.style.transform = el.style.transitionDuration = ''
		const cb = (state.moveCb = (event?: Event) => {
			if (event !== undefined && event.target !== el) return
			if (
				event === undefined ||
				(event instanceof TransitionEvent && event.propertyName.endsWith('transform'))
			) {
				el.removeEventListener('transitionend', cb)
				state.moveCb = undefined
				removeTransitionClass(el, moveClass)
			}
		})
		el.addEventListener('transitionend', cb)
	}
}

// ---------------------------------------------------------------------------------------------
// Effect UI half.

// On each transitioning element. `beforeCommit` runs it in the flush that inserted the element,
// before the browser computes its style, as Vue's `beforeEnter` does.
const TrackTransition = Mount.make(
	'TrackTransition',
	{ args: TrackArgs, beforeCommit: true },
	(node: unknown, args, changes) =>
		node instanceof Element
			? Effect.sync(() => start(node, args)).pipe(
					Effect.andThen(
						Stream.runForEach(changes, (next) => Effect.sync(() => follow(node, next))),
					),
					Effect.as(Component.noop),
				)
			: Effect.succeed(Component.noop),
)

// Lives as long as the instance: its first message says the instance mounted, its end that it
// unmounted. Hooks report through it, since an element's own mount ends when the view drops it.
const RunOwner = Command.make(
	'TransitionOwner',
	{ args: { group: Schema.Boolean }, stream: true },
	({ group }) =>
		Stream.callback<Message>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					const owner: Owner = {
						id: `transition-${++ownerCount}`,
						group,
						closed: false,
						send: (message) => {
							if (!owner.closed) Queue.offerUnsafe(queue, message)
						},
						present: new Set(),
						leaving: new Map(),
						starting: undefined,
						blocking: undefined,
						held: undefined,
						positions: undefined,
					}
					owners.set(owner.id, owner)
					owner.send(TransitionMessage.Started({ owner: owner.id }))
					return owner
				}),
				(owner) =>
					Effect.sync(() => {
						owner.closed = true
						owners.delete(owner.id)
					}),
			),
		),
)

type Target = View.PartTarget<string> & { readonly elementKey?: string | undefined }

const define = <
	const Name extends string,
	P extends typeof TransitionProps | typeof TransitionGroupProps,
>(
	name: Name,
	props: P,
	group: boolean,
) =>
	Html.component({
		name,
		props,
		model: Schema.Struct({ owner: Schema.NullOr(Schema.String) }),
		message: TransitionMessage,
		events: TransitionEvents,
		restore: false,
	}).make({
		init: ($) => $.set({ owner: null }).run(RunOwner.make({ group })),
		update: {
			Started: ($, { owner }) => $.evolve({ owner }),
			Entered: ($, { key }) => $.emit(TransitionEvents.AfterEnter({ key })),
			Left: ($, { key }) => $.emit(TransitionEvents.AfterLeave({ key })),
		},
		parts: (p, model) => {
			const owner = ownerOf(model.owner)
			if (group && owner !== undefined) recordPositions(owner)
			const part = p.part((b, key: string) =>
				b.onMount(TrackTransition({ ...p.props, owner: model.owner, key })),
			)
			// A headless view must give a node, so nothing is an empty text node, as Vue's comment.
			function el<B extends Target>(element: B): ReturnType<B['attr']>
			function el<B extends Target>(
				element: B | false | null | undefined,
			): ReturnType<B['attr']> | View.Text
			function el<B extends Target>(element: B | false | null | undefined) {
				return element ? part(element, element.elementKey ?? '') : View.text('')
			}
			return { el: View.wrapPart(part, el) }
		},
	})

/**
 * Vue's `<Transition>`: pass the one element that comes and goes, or nothing, to `transition.el`.
 *
 * ```ts
 * Transition(h, {
 *   props: { name: "fade" },
 *   view: (transition) => transition.el(model.open && h.div.class("panel").children(...)),
 * })
 * ```
 *
 * Key elements the view swaps (`v-if`/`v-else`, `:key`), as Vue keys them: `h.div.key("a")`.
 */
export const Transition = define('Transition', TransitionProps, false)

/**
 * Vue's `<TransitionGroup>`: decorate each keyed child with `group.el`. The view draws the
 * children's parent, Vue's `tag`, as a headless view gives one node.
 *
 * ```ts
 * TransitionGroup(h, {
 *   props: { name: "list" },
 *   view: (group) => h.ul(items.map((item) => group.el(h.li.key(item.id)).children(item.name))),
 * })
 * ```
 */
export const TransitionGroup = define('TransitionGroup', TransitionGroupProps, true)
