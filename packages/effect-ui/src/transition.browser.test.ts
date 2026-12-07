// Vue's <Transition> and <TransitionGroup> and ours run on one page, driven by the same state
// changes. On every frame, both roots must show the same elements with the same classes and fire
// the same transition events: one clock, so the comparison doesn't depend on real time.
import { Effect, Layer, Schema } from 'effect'
import { Component, Mount } from 'effect/ui'
import { BrowserHost, Html } from 'effect/ui/html'
import { expect, test } from 'vite-plus/test'
import {
	createApp,
	createCommentVNode,
	defineComponent,
	h as vh,
	reactive,
	Teleport as VueTeleport,
	Transition as VueTransition,
	TransitionGroup as VueTransitionGroup,
} from 'vue'

import { keep, Transition, TransitionGroup } from './transition.ts'

const style = document.head.appendChild(document.createElement('style'))
style.textContent = `
.fade-enter-active, .fade-leave-active { transition: opacity 100ms linear }
.fade-enter-from, .fade-leave-to { opacity: 0 }
.box, .item { height: 20px }
.list { position: relative; margin: 0; padding: 0; list-style: none }
.list-move, .list-enter-active, .list-leave-active { transition: all 100ms ease }
.list-enter-from, .list-leave-to { opacity: 0; transform: translateX(30px) }
.list-leave-active { position: absolute }
`

// Timers fire on the first frame after they're due. Vue's and ours are set a moment apart, and a
// frame can fall between two real timers; two set in one frame always fire in one frame here.
const frameTime = () => Number(document.timeline.currentTime ?? 0)
const timers = new Map<number, { readonly at: number; readonly run: () => void }>()
let timerId = 0
Object.assign(window, {
	setTimeout: (handler: TimerHandler, ms?: number, ...args: Array<unknown>): number => {
		const id = ++timerId
		const run = () => (typeof handler === 'function' ? handler(...args) : undefined)
		timers.set(id, { at: frameTime() + (ms ?? 0), run })
		return id
	},
	clearTimeout: (id?: number) => {
		if (id !== undefined) timers.delete(id)
	},
})

// Started before either root, so it runs first in every frame.
let frame = 0
const tick = (time: number) => {
	frame++
	requestAnimationFrame(tick)
	for (const [id, timer] of timers) {
		if (timer.at > time) continue
		timers.delete(id)
		timer.run()
	}
}
requestAnimationFrame(tick)

const State = Schema.Struct({
	scenario: Schema.Literals(['none', 'fade', 'outin', 'group', 'teleport']),
	open: Schema.Boolean,
	k: Schema.String,
	items: Schema.Array(Schema.String),
})
type State = typeof State.Type
let state: State = { scenario: 'none', open: false, k: 'a', items: [] }

// Each root has the element its app mounts on and a target to teleport into.
const area = () => {
	const root = document.body.appendChild(document.createElement('div'))
	root.style.cssText =
		'position: relative; display: inline-block; width: 300px; vertical-align: top'
	return {
		root,
		mount: root.appendChild(document.createElement('div')),
		target: root.appendChild(document.createElement('div')),
	}
}
const areas = { vue: area(), eui: area() }
const roots = { vue: areas.vue.root, eui: areas.eui.root }
type Root = keyof typeof roots

// As the App's Teleport: moves the node into the target and keeps the target, which the renderer
// removes the node through. It runs after commit, once the transition tracked the node in its
// anchor, so only `keep` makes the target hold the node through its leave.
const Teleport = Mount.make('Teleport', {}, (node: unknown) =>
	Effect.sync(() => {
		if (!(node instanceof Element)) return Component.noop
		areas.eui.target.appendChild(node)
		keep(areas.eui.target)
		return Component.noop
	}),
)

const vueState = reactive({ ...state, items: [...state.items] })
const vueBox = (id: string) => vh('div', { key: id, class: 'box', 'data-t': id }, id)
const VueDemo = defineComponent(() => () => {
	switch (vueState.scenario) {
		case 'fade':
			return vh(VueTransition, { name: 'fade' }, () =>
				vueState.open ? vueBox('box') : createCommentVNode('v-if', true),
			)
		case 'outin':
			return vh(VueTransition, { name: 'fade', mode: 'out-in' }, () =>
				vueState.k ? vueBox(vueState.k) : createCommentVNode('v-if', true),
			)
		case 'group':
			return vh(VueTransitionGroup, { name: 'list', tag: 'ul', class: 'list' }, () =>
				vueState.items.map((i) => vh('li', { key: i, class: 'item', 'data-t': i }, i)),
			)
		case 'teleport':
			return vh(VueTeleport, { to: areas.vue.target }, [
				vh(VueTransition, { name: 'fade' }, () =>
					vueState.open ? vueBox('box') : createCommentVNode('v-if', true),
				),
			])
		default:
			return vh('div')
	}
})

const Demo = Html.component({
	name: 'Demo',
	props: State,
	model: Schema.Struct({}),
	message: Schema.Never,
}).make({
	init: () => ({}),
	update: ($) => $.model,
	view: (h) => {
		const s = h.props
		const box = (id: string) => h.div.key(id).class('box').attr('data-t', id).children(id)
		switch (s.scenario) {
			case 'fade':
				return Transition(h, {
					key: 'fade',
					props: { name: 'fade' },
					view: (transition) => transition.el(s.open && box('box')),
				})
			case 'outin':
				return Transition(h, {
					key: 'outin',
					props: { name: 'fade', mode: 'out-in' },
					view: (transition) => transition.el(s.k !== '' && box(s.k)),
				})
			case 'group':
				return TransitionGroup(h, {
					key: 'group',
					props: { name: 'list' },
					view: (group) =>
						h.ul
							.class('list')
							.children(
								s.items.map((i) =>
									group.el(h.li.key(i).class('item').attr('data-t', i)).children(i),
								),
							),
				})
			case 'teleport':
				// The renderer owns the anchor; only its conditional child moves.
				return h.span.children(
					Transition(h, {
						key: 'teleport',
						props: { name: 'fade' },
						view: (transition) => transition.el(s.open && box('box').onMount(Teleport())),
					}),
				)
			default:
				return h.div()
		}
	},
})

createApp(VueDemo).mount(areas.vue.mount)
const setProps = await new Promise<(next: State) => void>((resolve) => {
	Effect.runFork(
		Layer.launch(
			Layer.effectDiscard(
				Effect.map(BrowserHost.mountEffect(Demo, state, areas.eui.mount), (root) =>
					resolve((next) => root.setProps(next)),
				),
			),
		),
	)
})

const set = (patch: Partial<State>) => {
	state = { ...state, ...patch }
	Object.assign(vueState, patch)
	setProps(state)
}

// ---- What each root shows, by frame: elements that are shown, in order, with their classes.
// An out-in element waiting for the leave before it is in the DOM, but hidden.

const shown = (root: Root) =>
	Array.from(roots[root].querySelectorAll<HTMLElement>('[data-t]')).filter(
		(el) => el.style.display !== 'none',
	)
const describe = (root: Root) =>
	shown(root)
		.map((el) => `${el.dataset.t}.${el.className.split(' ').join('.')}`)
		.join(' ')

const trace: Record<Root, Array<string>> = { vue: [], eui: [] }
const last: Record<Root, { frame: number; view: string; before: string }> = {
	vue: { frame: 0, view: '', before: '' },
	eui: { frame: 0, view: '', before: '' },
}
// Keeps the last view of each frame: writes inside one frame are one change to CSS.
const look = (root: Root) => {
	const view = describe(root)
	const at = last[root]
	if (view === at.view) return
	if (at.frame === frame) {
		trace[root].pop()
		if (view === at.before) {
			at.view = view
			return
		}
	} else at.before = at.view
	at.frame = frame
	at.view = view
	trace[root].push(`${frame} ${view}`)
}

const waiters = new Set<() => boolean>()
const check = () => {
	for (const waiter of waiters) if (waiter()) waiters.delete(waiter)
}
// Style is computed after each root's writes: in one document, one root's forced reflow would
// otherwise start the other's transitions at a different moment than its own would.
new MutationObserver(() => {
	document.getAnimations()
	look('vue')
	look('eui')
	check()
}).observe(document.body, {
	subtree: true,
	childList: true,
	attributes: true,
	attributeFilter: ['class', 'style'],
})
for (const type of ['transitionrun', 'transitionstart', 'transitionend', 'transitioncancel']) {
	// Recorded before the element's own listeners, which may remove it from its root.
	document.addEventListener(
		type,
		(event) => {
			if (!(event instanceof TransitionEvent) || !(event.target instanceof HTMLElement)) return
			const root = roots.vue.contains(event.target) ? 'vue' : 'eui'
			trace[root].push(`${frame} ${event.target.dataset.t} ${type} ${event.propertyName}`)
		},
		true,
	)
	document.addEventListener(type, check)
}

const until = (done: () => boolean) =>
	new Promise<void>((resolve) => {
		const waiter = () => {
			if (!done()) return false
			resolve()
			return true
		}
		if (!waiter()) waiters.add(waiter)
	})
const both = (done: (root: Root) => boolean) => until(() => done('vue') && done('eui'))
const has = (id: string, cls: string) => (root: Root) =>
	shown(root).some((el) => el.dataset.t === id && el.classList.contains(cls))
// Both roots show `ids`, in order, with no transition classes left.
const settled = (...ids: Array<string>) =>
	both((root) => {
		const els = shown(root)
		return (
			els.map((el) => el.dataset.t).join() === ids.join() &&
			els.every((el) => el.className === 'box' || el.className === 'item')
		)
	})

const task = () =>
	new Promise<void>((resolve) => {
		const channel = new MessageChannel()
		channel.port1.onmessage = () => resolve()
		channel.port2.postMessage(null)
	})
const afterFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
// A change lands in a task after a frame's rendering, as a click does. Style is computed once
// both roots are done, so one root's forced reflow can't start the other's transitions early.
// A change lands in a task after a frame's rendering, as a click does.
const step = async (patch: Partial<State>) => {
	await afterFrame()
	await task()
	set(patch)
}

const scenario = async (start: Partial<State>, ...ids: Array<string>) => {
	set({ scenario: 'none', open: false, k: 'a', items: [] })
	await settled()
	set(start)
	await settled(...ids)
	trace.vue = []
	trace.eui = []
}
// Sorted within a frame: the order of writes inside one frame isn't something CSS sees.
const frames = (root: Root) =>
	trace[root].toSorted((a, b) => Number.parseInt(a) - Number.parseInt(b) || a.localeCompare(b))
const expectSameFrames = () => {
	expect(trace.vue.length).toBeGreaterThan(0)
	expect(frames('eui')).toEqual(frames('vue'))
}

test('a fade in and out lands on the same frames as Vue', async () => {
	await scenario({ scenario: 'fade' })
	await step({ open: true })
	await settled('box')
	await step({ open: false })
	await settled()
	expectSameFrames()
})

test('toggling mid-transition cancels and restarts on the same frames as Vue', async () => {
	await scenario({ scenario: 'fade' })
	await step({ open: true })
	await both(has('box', 'fade-enter-to'))
	await step({ open: false })
	await both(has('box', 'fade-leave-to'))
	await step({ open: true })
	await settled('box')
	await step({ open: false })
	await step({ open: true })
	await settled('box')
	expectSameFrames()
})

test('out-in enters the new element when the old one has left, as Vue does', async () => {
	await scenario({ scenario: 'outin', k: 'a' }, 'a')
	await step({ k: 'b' })
	await settled('b')
	await step({ k: 'c' })
	await both(has('b', 'fade-leave-to'))
	// Replaces `c` before it ever entered.
	await step({ k: 'd' })
	await settled('d')
	expectSameFrames()
})

test('out-in waits only when one element replaces another, as Vue does', async () => {
	await scenario({ scenario: 'outin', k: 'a' }, 'a')
	await step({ k: 'b' })
	await both(has('a', 'fade-leave-to'))
	// Back to the key that is leaving: a new `a` enters once the old one has left.
	await step({ k: 'a' })
	await settled('a')
	await step({ k: '' })
	await both(has('a', 'fade-leave-to'))
	// Nothing was shown, so `b` enters while `a` is still leaving.
	await step({ k: 'b' })
	await settled('b')
	expectSameFrames()
})

test('a group enters, leaves and moves its items on the same frames as Vue', async () => {
	await scenario({ scenario: 'group', items: ['a', 'b', 'c'] }, 'a', 'b', 'c')
	await step({ items: ['a', 'd', 'b', 'c'] })
	await settled('a', 'd', 'b', 'c')
	await step({ items: ['a', 'd', 'c'] })
	await settled('a', 'd', 'c')
	await step({ items: ['c', 'a', 'd'] })
	await settled('c', 'a', 'd')
	await step({ items: ['c', 'd', 'e'] })
	await both(has('e', 'list-enter-to'))
	await step({ items: ['a', 'c', 'd', 'e'] })
	await settled('a', 'c', 'd', 'e')
	await step({ items: ['e', 'd', 'c', 'a'] })
	await both(has('c', 'list-move'))
	await step({ items: ['d', 'e', 'a'] })
	await settled('d', 'e', 'a')
	expectSameFrames()
})

test('a teleported element leaves where it was moved to, as Vue does', async () => {
	await scenario({ scenario: 'teleport' })
	await step({ open: true })
	await settled('box')
	await step({ open: false })
	await both(has('box', 'fade-leave-to'))
	for (const root of ['vue', 'eui'] as const) {
		expect(shown(root)[0]?.parentNode).toBe(areas[root].target)
	}
	await settled()
	expectSameFrames()
	expect(Object.hasOwn(areas.eui.target, 'removeChild')).toBe(false)
})

test('a transition that unmounts mid-change stops its work and gives its parent back', async () => {
	await scenario({ scenario: 'fade' })
	await step({ open: true })
	await settled('box')
	expect(Object.hasOwn(areas.eui.mount, 'removeChild')).toBe(true)
	await step({ scenario: 'none' })
	await settled()
	expect(Object.hasOwn(areas.eui.mount, 'removeChild')).toBe(false)

	// The list goes with its items mid-way: `b` leaving, `c` moving and `d` entering.
	await scenario({ scenario: 'group', items: ['a', 'b', 'c'] }, 'a', 'b', 'c')
	await step({ items: ['a', 'c', 'd'] })
	await both((root) => has('b', 'list-leave-from')(root) && has('d', 'list-enter-from')(root))
	const gone = shown('eui')
	await step({ scenario: 'none' })
	await settled()
	const writes: Array<string> = []
	const watch = new MutationObserver((records) => {
		for (const r of records) if (r.target instanceof Element) writes.push(r.target.className)
	})
	for (const el of gone) watch.observe(el, { attributes: true })
	// Past the frames their enter, leave and move would have written in.
	for (let n = 0; n < 4; n++) await afterFrame()
	expect(writes).toEqual([])
})
