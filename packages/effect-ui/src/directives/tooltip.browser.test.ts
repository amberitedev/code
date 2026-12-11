// `v-tooltip` and its port on one page: hovering the same element shows the same panel, with the
// same classes, attributes, text and arrow, at the same place next to the element.
import '../../../../apps/app-ui/src/styles.css'

import { Effect, Fiber, Layer, Schema } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { BrowserHost, Html } from 'effect/ui/html'
import { userEvent } from 'vite-plus/test/browser'
import { beforeAll, expect, test, vi } from 'vite-plus/test'
import { createApp, h as vh } from 'vue'

import { TooltipDirective } from '../components/floating/TooltipDirective.ts'
import OldTooltipReference from '../testing/OldTooltipReference.vue'
import { TooltipMount } from './tooltip.ts'

document.documentElement.classList.add('cocoa-mode')

// The panel's font loads once text first needs it. Loaded first, so neither side is measured
// with the fallback.
beforeAll(async () => {
	const probe = document.body.appendChild(document.createElement('div'))
	probe.className = 'v-popper__inner text-sm font-medium'
	probe.textContent = 'Font'
	probe.getBoundingClientRect()
	await document.fonts.ready
	probe.remove()
})

type Side = 'top' | 'right' | 'bottom' | 'left'

interface Case {
	readonly text: string
	readonly placement?: Side
	/** The element sits in the window's bottom-right corner, so the panel flips and shifts. */
	readonly cornered?: boolean
}

const REFERENCE = 'tooltip-reference'

const area = (cornered: boolean | undefined) => {
	const root = document.body.appendChild(document.createElement('div'))
	root.style.cssText = cornered
		? 'position: fixed; right: 4px; bottom: 4px'
		: 'position: fixed; left: 200px; top: 200px'
	return root
}

const mountVue = ({ text, placement, cornered }: Case) => {
	const root = area(cornered)
	const app = createApp({ render: () => vh(OldTooltipReference, { text, placement }) })
	app.mount(root)
	return () => {
		app.unmount()
		root.remove()
	}
}

const mountEffect = async ({ text, placement, cornered }: Case) => {
	const root = area(cornered)
	const Page = Html.component({
		name: 'Page',
		model: Schema.Struct({}),
		message: Schema.Never,
	}).make({
		init: () => ({}),
		update: ($) => $.model,
		view: (h) =>
			h.div.children(
				h.span
					.class(REFERENCE)
					.onMount(TooltipMount(placement ? { text, placement } : { text }))
					.children('Hover me'),
				TooltipDirective(h, {}),
			),
	})
	const mounted = Promise.withResolvers<void>()
	const fiber = Effect.runFork(
		Effect.scoped(
			BrowserHost.mountEffect(Page, {}, root).pipe(
				Effect.andThen(Effect.sync(() => mounted.resolve())),
				Effect.andThen(Effect.never),
			),
		).pipe(Effect.provide(Layer.succeed(AtomRegistry.AtomRegistry, AtomRegistry.make()))),
	)
	await mounted.promise
	return async () => {
		await Effect.runPromise(Fiber.interrupt(fiber))
		root.remove()
	}
}

const styleOf = (element: HTMLElement) =>
	Object.fromEntries(
		Array.from(element.style).map((name) => [name, element.style.getPropertyValue(name)]),
	)

const describe = (element: HTMLElement, origin: DOMRect) => {
	const rect = element.getBoundingClientRect()
	return {
		tag: element.tagName,
		classes: Array.from(element.classList).sort(),
		attributes: Object.fromEntries(
			Array.from(element.attributes)
				.filter(({ name }) => name !== 'class' && name !== 'style')
				.map(({ name, value }) => [name, value]),
		),
		style: styleOf(element),
		box: [rect.x - origin.x, rect.y - origin.y, rect.width, rect.height].map(Math.round),
	}
}

/** Hovers the reference and reads it and the shown panel once placed and done animating. */
const hoverAndRead = async () => {
	const reference = document.querySelector<HTMLElement>(`.${REFERENCE}`)
	if (!reference) throw new Error('No reference')
	await userEvent.hover(reference)
	const panel = await vi.waitFor(
		() => {
			const found = document.querySelector<HTMLElement>('body > .v-popper__inner')
			const arrow = found?.querySelector<HTMLElement>('.tooltip-arrow')
			// Placed: the arrow got its offset along the edge.
			if (!found || !arrow || (!arrow.style.left && !arrow.style.top)) throw new Error('Not shown')
			for (const animation of found.getAnimations({ subtree: true })) animation.finish()
			if (found.className.includes('tooltip-enter')) throw new Error('Entering')
			return found
		},
		{ timeout: 2000 },
	)
	const origin = reference.getBoundingClientRect()
	const arrow = panel.querySelector<HTMLElement>('.tooltip-arrow')
	if (!arrow) throw new Error('No arrow')
	const read = {
		reference: { attributes: describe(reference, origin).attributes },
		panel: { ...describe(panel, origin), text: panel.textContent },
		arrow: describe(arrow, origin),
	}
	await userEvent.unhover(reference)
	return read
}

const compare = async (tooltip: Case) => {
	const unmountVue = mountVue(tooltip)
	const vue = await hoverAndRead()
	unmountVue()
	const unmountEffect = await mountEffect(tooltip)
	const effect = await hoverAndRead()
	await unmountEffect()
	expect(effect).toEqual(vue)
	expect(document.querySelector('.v-popper__inner')).toBeNull()
}

test('a tooltip shows above its element, as v-tooltip did', () => compare({ text: 'Hello world' }))

test('a tooltip shows at a placement modifier', () =>
	compare({ text: 'Below the element', placement: 'bottom' }))

test('a tooltip with no room flips and shifts into the window', () =>
	compare({
		text: 'A long tooltip that has no room on the right of the window',
		placement: 'right',
		cornered: true,
	}))
