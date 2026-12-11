// Tooltip and its port side by side: hovering or pinning shows the same teleported panel in `body`
// (with rich `popper` slot content or plain `text`), and leaving removes it.
import '../../../../../apps/app-ui/src/styles.css'

import type { Placement } from '@floating-ui/dom'
import OldTooltip from '@modrinth/ui/src/components/floating/Tooltip.vue'
import OldTooltipDirective from '@modrinth/ui/src/components/floating/TooltipDirective.vue'
import { Effect, Fiber, Layer, Schema } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { BrowserHost, Html } from 'effect/ui/html'
import { userEvent } from 'vite-plus/test/browser'
import { beforeAll, expect, test, vi } from 'vite-plus/test'
import { createApp, h as vh } from 'vue'

import { Tooltip } from './Tooltip.ts'
import { TooltipDirective } from './TooltipDirective.ts'

document.documentElement.classList.add('cocoa-mode')

beforeAll(async () => {
	const medium = document.body.appendChild(document.createElement('div'))
	medium.className = 'v-popper__inner text-sm font-medium'
	medium.textContent = 'Font'
	medium.getBoundingClientRect()
	const bold = document.body.appendChild(document.createElement('div'))
	bold.className = 'v-popper__inner v-popper--theme-dismissable-prompt'
	bold.textContent = 'Font'
	bold.getBoundingClientRect()
	await document.fonts.ready
	medium.remove()
	bold.remove()
})

interface Case {
	readonly placement?: Placement
	readonly theme?: string
	readonly panelClass?: string
	readonly interactive?: boolean
	readonly popperText?: string
	readonly text?: string
	readonly cornered?: boolean
}

const TRIGGER = 'rich-tooltip-trigger'

const area = (cornered: boolean | undefined) => {
	const root = document.body.appendChild(document.createElement('div'))
	root.style.cssText = cornered
		? 'position: fixed; right: 4px; bottom: 4px'
		: 'position: fixed; left: 200px; top: 200px'
	return root
}

const mountVue = (opts: Case) => {
	const root = area(opts.cornered)
	const slots: Record<string, () => unknown> = {
		default: () => vh('span', { class: TRIGGER }, 'Hover me'),
	}
	if (opts.popperText) {
		slots.popper = () => vh('div', { class: 'flex gap-1' }, opts.popperText)
	}
	const app = createApp({
		render: () =>
			vh('div', [
				vh(
					OldTooltip,
					{
						placement: opts.placement,
						theme: opts.theme,
						panelClass: opts.panelClass,
						interactive: opts.interactive,
						text: opts.text,
						delay: 0,
					},
					slots,
				),
				vh(OldTooltipDirective),
			]),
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
			h.div.children(
				Tooltip(h, {
					props: {
						delay: 0,
						...(opts.placement ? { placement: opts.placement } : {}),
						...(opts.theme ? { theme: opts.theme } : {}),
						...(opts.panelClass ? { panelClass: opts.panelClass } : {}),
						...(opts.interactive !== undefined ? { interactive: opts.interactive } : {}),
						...(opts.text !== undefined ? { text: opts.text, hasPopper: false } : {}),
					},
					slots: {
						default: h.span.class(TRIGGER).children('Hover me'),
						...(opts.popperText
							? { popper: h.div.class('flex gap-1').children(opts.popperText) }
							: {}),
					},
				}),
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

const hoverReadAndLeave = async () => {
	const trigger = document.querySelector<HTMLElement>(`.${TRIGGER}`)
	if (!trigger) throw new Error('No trigger')
	await userEvent.hover(trigger)
	const panel = await vi.waitFor(
		() => {
			const found = document.querySelector<HTMLElement>('body > .v-popper__inner')
			const arrow = found?.querySelector<HTMLElement>('.tooltip-arrow')
			if (!found || !arrow || (!arrow.style.left && !arrow.style.top)) throw new Error('Not shown')
			for (const animation of found.getAnimations({ subtree: true })) animation.finish()
			if (found.className.includes('tooltip-enter')) throw new Error('Entering')
			return found
		},
		{ timeout: 2000 },
	)
	const origin = trigger.getBoundingClientRect()
	const arrow = panel.querySelector<HTMLElement>('.tooltip-arrow')
	if (!arrow) throw new Error('No arrow')
	const read = {
		panel: { ...describe(panel, origin), text: panel.textContent },
		arrow: describe(arrow, origin),
	}
	await userEvent.unhover(trigger)
	await vi.waitFor(
		() => {
			const remaining = document.querySelector<HTMLElement>('body > .v-popper__inner')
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
	let vue: Awaited<ReturnType<typeof hoverReadAndLeave>>
	try {
		vue = await hoverReadAndLeave()
	} finally {
		unmountVue()
	}
	const unmountEffect = await mountEffect(opts)
	let effect: Awaited<ReturnType<typeof hoverReadAndLeave>>
	try {
		effect = await hoverReadAndLeave()
	} finally {
		await unmountEffect()
	}
	expect(effect).toEqual(vue)
	expect(document.querySelector('body > .v-popper__inner')).toBeNull()
}

test('Tooltip with popper slot matches the original open, positioned and closed', () =>
	compare({
		popperText: 'Rich popper content',
		placement: 'bottom',
		panelClass: '!rounded-2xl !p-2',
	}))

test('interactive Tooltip with dismissable-prompt theme matches the original', () =>
	compare({
		popperText: 'Interactive details',
		placement: 'top',
		theme: 'dismissable-prompt',
		interactive: true,
	}))

test('Tooltip with no room flips and shifts into the window like the original', () =>
	compare({
		popperText: 'A long rich tooltip that has no room on the right edge',
		placement: 'right',
		cornered: true,
	}))

test('text-only Tooltip delegates to TooltipDirective and matches the original', () =>
	compare({ text: 'Plain tooltip text', placement: 'top' }))
