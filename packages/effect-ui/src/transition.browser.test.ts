// Vue's <Transition> and <TransitionGroup> and ours run on one page, driven by the same state
// changes. On every frame, both roots must show the same elements with the same classes and fire
// the same transition events: one clock, so the comparison doesn't depend on real time.
import { Effect, Layer, Schema } from 'effect'
import { BrowserHost, Html } from 'effect/ui/html'
import { expect, test } from 'vite-plus/test'
import {
	createApp,
	createCommentVNode,
	defineComponent,
	h as vh,
	reactive,
	Transition as VueTransition,
	TransitionGroup as VueTransitionGroup,
} from 'vue'

import { Transition, TransitionGroup } from './transition.ts'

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

// Started before either root, so it runs first in every frame.
let frame = 0
const tick = () => {
	frame++
	requestAnimationFrame(tick)
}
requestAnimationFrame(tick)

const State = Schema.Struct({
	scenario: Schema.Literals(['none', 'fade', 'outin', 'group']),
	open: Schema.Boolean,
	k: Schema.String,
	items: Schema.Array(Schema.String),
})
type State = typeof State.Type
let state: State = { scenario: 'none', open: false, k: 'a', items: [] }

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
			default:
				return h.div()
		}
	},
})

const roots = { vue: document.createElement('div'), eui: document.createElement('div') }
type Root = keyof typeof roots
for (const root of Object.values(roots)) {
	root.style.cssText =
		'position: relative; display: inline-block; width: 300px; vertical-align: top'
	document.body.appendChild(root)
}
createApp(VueDemo).mount(roots.vue)
const setProps = await new Promise<(next: State) => void>((resolve) => {
	Effect.runFork(
		Layer.launch(
			Layer.effectDiscard(
				Effect.map(BrowserHost.mountEffect(Demo, state, roots.eui), (root) =>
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
new MutationObserver(() => {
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
const step = async (patch: Partial<State>) => {
	await afterFrame()
	await task()
	set(patch)
	await task()
	document.getAnimations()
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
