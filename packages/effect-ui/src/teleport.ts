import { Effect, Schema } from 'effect'
import { Component, Mount } from 'effect/ui'

import { keep } from './transition.ts'

/**
 * Vue's `<Teleport to>`: the anchor's children show at the end of `to`, a selector such as `body`
 * or `#teleports`.
 *
 * ```ts
 * h.span.attr('hidden', '').onMount(Teleport({ to: 'body' })).children(open && h.div.class('modal-root'))
 * ```
 *
 * The renderer owns the anchor and goes on adding and removing its children there; the anchor
 * forwards each to `to`. When the anchor goes, its children come back into it, so they leave the
 * page with it. A missing target leaves the children in the hidden anchor, where Vue drew nothing.
 * `to` is read once.
 */
export const Teleport = Mount.make(
	'Teleport',
	{ args: { to: Schema.String }, beforeCommit: true },
	(anchor: Element, { to }) =>
		Effect.suspend(() => {
			const target = anchor.ownerDocument.querySelector(to)
			if (target === null) return Effect.succeed(Component.noop)
			// Runs until the anchor goes, as a `beforeCommit` body can't require a Scope. The anchor's
			// Scope interrupts it, which puts the children back before the renderer removes the anchor.
			const restore = forward(anchor, target)
			return Effect.never.pipe(Effect.ensuring(Effect.sync(restore)))
		}),
)

const PATCHED = ['insertBefore', 'appendChild', 'moveBefore', 'removeChild', 'textContent']

// Sends the DOM writes the renderer makes on the anchor to a range of `target` between two empty
// text nodes, as Vue 3.5 marks a Teleport's range. The renderer finds a child's parent with
// `parentNode`, so a write it makes there directly lands in the range too.
const forward = (anchor: Element, target: Element) => {
	const document = anchor.ownerDocument
	const start = target.appendChild(document.createTextNode(''))
	const end = target.appendChild(document.createTextNode(''))
	const range = () => {
		const nodes: Array<Node> = []
		for (let node = start.nextSibling; node !== null && node !== end; node = node.nextSibling)
			nodes.push(node)
		return nodes
	}
	const insert = <T extends Node>(node: T, before: Node | null): T =>
		target.insertBefore(node, before?.parentNode === target ? before : end)
	// Through the parent the node is in, so a transition's leave (transition.ts) still runs.
	const remove = <T extends Node>(node: T): T => {
		node.parentNode?.removeChild(node)
		return node
	}
	// Children the view gave before this ran: a transition started on one kept the anchor.
	const present = Array.from(anchor.childNodes)
	if (present.length > 0) keep(target)
	for (const node of present) insert(node, null)
	Object.defineProperties(anchor, {
		insertBefore: { configurable: true, value: insert },
		appendChild: { configurable: true, value: <T extends Node>(node: T) => insert(node, null) },
		// Without `moveBefore`, the renderer moves a child with `insertBefore`.
		moveBefore: { configurable: true, value: undefined },
		removeChild: { configurable: true, value: remove },
		textContent: {
			configurable: true,
			get: () => '',
			set: () => {
				for (const node of range()) remove(node)
			},
		},
	})
	return () => {
		for (const name of PATCHED) Reflect.deleteProperty(anchor, name)
		for (const node of range()) anchor.appendChild(node)
		start.remove()
		end.remove()
	}
}

/**
 * Moves `element` itself into `to` (between two empty text nodes, as Vue 3.5 marks a Teleport's
 * range) and calls `keep(target)` so a wrapping `Transition` still runs its leave before removal.
 * Used when a component has no `<span hidden>` anchor in the original DOM (e.g. `FloatingMenu`).
 */
export const teleportNode = (element: Element, to: string): (() => void) => {
	const doc = element.ownerDocument
	const target = doc.querySelector(to)
	if (target === null) return () => {}
	const start = target.appendChild(doc.createTextNode(''))
	const end = target.appendChild(doc.createTextNode(''))
	keep(target)
	target.insertBefore(element, end)
	return () => {
		start.remove()
		end.remove()
	}
}
