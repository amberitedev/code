// FloatingMenu and its port side by side: opening shows the same teleported panel in `body`, with
// the same classes, attributes, styles, arrow and position relative to the trigger, and closing
// removes it.
import '../../../../../apps/app-ui/src/styles.css'

import type { Placement } from '@floating-ui/dom'
import OldFloatingMenu from '@modrinth/ui/src/components/floating/FloatingMenu.vue'
import { Effect, Fiber, Layer, Schema } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { BrowserHost, Html } from 'effect/ui/html'
import { userEvent } from 'vite-plus/test/browser'
import { beforeAll, expect, test, vi } from 'vite-plus/test'
import { createApp, h as vh } from 'vue'

import { dismissFloatingMenus } from '../../providers/floating-menu.ts'
import { FloatingMenu } from './FloatingMenu.ts'

document.documentElement.classList.add('cocoa-mode')

beforeAll(async () => {
	const probe = document.body.appendChild(document.createElement('div'))
	probe.className = 'v-popper__inner text-sm font-medium'
	probe.textContent = 'Font'
	probe.getBoundingClientRect()
	await document.fonts.ready
	probe.remove()
})

interface Case {
	readonly placement?: Placement
	readonly trigger?: 'click' | 'hover'
	readonly bare?: boolean
	readonly arrow?: boolean
	readonly panelClass?: string
	readonly cornered?: boolean
}

const TRIGGER = 'floating-menu-trigger'

const area = (cornered: boolean | undefined) => {
	const root = document.body.appendChild(document.createElement('div'))
	root.style.cssText = cornered
		? 'position: fixed; right: 4px; bottom: 4px'
		: 'position: fixed; left: 200px; top: 200px'
	return root
}

const mountVue = (opts: Case) => {
	const root = area(opts.cornered)
	const app = createApp({
		render: () =>
			vh(
				OldFloatingMenu,
				{
					placement: opts.placement,
					trigger: opts.trigger,
					bare: opts.bare,
					arrow: opts.arrow,
					panelClass: opts.panelClass,
				},
				{
					default: () => vh('button', { type: 'button', class: TRIGGER }, 'Open'),
					popper: () => vh('div', { class: 'p-2' }, 'Menu body content'),
				},
			),
	})
	app.mount(root)
	return () => {
		app.unmount()
		root.remove()
	}
}

const mountEffect = async (opts: Case) => {
	const root = area(opts.cornered)
	const Page = Html.component({
		name: 'Page',
		model: Schema.Struct({}),
		message: Schema.Never,
	}).make({
		init: () => ({}),
		update: ($) => $.model,
		view: (h) =>
			FloatingMenu(h, {
				props: {
					...(opts.placement ? { placement: opts.placement } : {}),
					...(opts.trigger ? { trigger: opts.trigger } : {}),
					...(opts.bare !== undefined ? { bare: opts.bare } : {}),
					...(opts.arrow !== undefined ? { arrow: opts.arrow } : {}),
					...(opts.panelClass ? { panelClass: opts.panelClass } : {}),
				},
				slots: {
					default: h.button.attr('type', 'button').class(TRIGGER).children('Open'),
					popper: h.div.class('p-2').children('Menu body content'),
				},
			}),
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

const openReadAndClose = async (opts: Case) => {
	const trigger = document.querySelector<HTMLElement>(`.${TRIGGER}`)
	if (!trigger) throw new Error('No trigger')
	if (opts.trigger === 'hover') {
		await userEvent.hover(trigger)
	} else {
		await userEvent.click(trigger)
	}
	const outer = await vi.waitFor(
		() => {
			const found = document.querySelector<HTMLElement>('body > [data-popper-placement]')
			if (!found) throw new Error('Not shown')
			if (found.style.left === '0px' && found.style.top === '0px') throw new Error('Not placed')
			for (const animation of found.getAnimations({ subtree: true })) animation.finish()
			if (found.className.includes('floating-expand-enter')) throw new Error('Entering')
			return found
		},
		{ timeout: 2000 },
	)
	const origin = trigger.getBoundingClientRect()
	const inner = outer.firstElementChild as HTMLElement | null
	if (!inner) throw new Error('No inner wrapper')
	const arrow = outer.querySelector<HTMLElement>('.tooltip-arrow')
	const read = {
		outer: describe(outer, origin),
		inner: { ...describe(inner, origin), text: inner.textContent },
		arrow: arrow ? describe(arrow, origin) : null,
	}
	if (opts.trigger === 'hover') {
		await userEvent.unhover(trigger)
	} else {
		await userEvent.keyboard('{Escape}')
	}
	await vi.waitFor(
		() => {
			const remaining = document.querySelector<HTMLElement>('body > [data-popper-placement]')
			if (remaining) {
				for (const animation of remaining.getAnimations({ subtree: true })) animation.finish()
				throw new Error('Still open')
			}
		},
		{ timeout: 2000 },
	)
	return read
}

const compare = async (opts: Case) => {
	const unmountVue = mountVue(opts)
	const vue = await openReadAndClose(opts)
	unmountVue()
	const unmountEffect = await mountEffect(opts)
	const effect = await openReadAndClose(opts)
	await unmountEffect()
	expect(effect).toEqual(vue)
	expect(document.querySelector('body > [data-popper-placement]')).toBeNull()
}

test('click FloatingMenu matches the original open, positioned and closed', () =>
	compare({ placement: 'bottom' }))

test('FloatingMenu with no room flips and shifts into the window like the original', () =>
	compare({ placement: 'right', cornered: true }))

test('bare FloatingMenu without arrow matches the original', () =>
	compare({ placement: 'bottom-end', bare: true, arrow: false, panelClass: 'rounded-2xl' }))

test('hover FloatingMenu matches the original', () =>
	compare({ trigger: 'hover', placement: 'top' }))

test('dismissFloatingMenus closes an open FloatingMenu', async () => {
	const unmountEffect = await mountEffect({ placement: 'bottom' })
	const trigger = document.querySelector<HTMLElement>(`.${TRIGGER}`)!
	await userEvent.click(trigger)
	await vi.waitFor(() => {
		expect(document.querySelector('body > [data-popper-placement]')).not.toBeNull()
	})
	dismissFloatingMenus()
	await vi.waitFor(() => {
		const el = document.querySelector<HTMLElement>('body > [data-popper-placement]')
		if (el) {
			for (const animation of el.getAnimations({ subtree: true })) animation.finish()
			throw new Error('Still open')
		}
	})
	await unmountEffect()
})
