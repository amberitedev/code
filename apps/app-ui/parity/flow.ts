// The steps a state takes, found by what a user sees, so one script drives both UIs.

import type { Locator, Page } from 'playwright'

import type { World } from './fake/world.ts'
import type { Area, Viewport } from './session.ts'

type Role = Parameters<Page['getByRole']>[0]

export type Target =
	| string
	| { readonly role: Role; readonly name: string; readonly nth?: number }
	| { readonly label: string }
	| { readonly placeholder: string }
	| { readonly text: string; readonly nth: number }

export type Step =
	| { readonly do: 'click'; readonly target: Target }
	| { readonly do: 'hover'; readonly target: Target }
	| { readonly do: 'fill'; readonly target: Target; readonly text: string }
	| { readonly do: 'press'; readonly key: string }
	| { readonly do: 'type'; readonly text: string }
	| { readonly do: 'open'; readonly path: string }
	| { readonly do: 'wait'; readonly ms: number }
	| { readonly do: 'wheel'; readonly target: Target; readonly dy: number }
	| { readonly do: 'mouse'; readonly x: number; readonly y: number }
	| { readonly do: 'rightClick'; readonly target: Target }
	/** Presses the button on `target` and keeps it down, to see the pressed look. */
	| { readonly do: 'hold'; readonly target: Target }
	| { readonly do: 'release' }
	| { readonly do: 'drag'; readonly from: Target; readonly to: Target }
	| { readonly do: 'back' }
	| { readonly do: 'reload' }

export interface State {
	/** Unique, and the folder its captures go in. */
	readonly name: string
	/** What the fake answers with. */
	readonly world: World
	readonly path: string
	readonly steps?: ReadonlyArray<Step>
	/** 1280 by 800 unless set. */
	readonly viewport?: Viewport
	/** What is judged: the whole window unless set. See `Area`. */
	readonly area?: Area
}

export const click = (target: Target): Step => ({ do: 'click', target })
export const hover = (target: Target): Step => ({ do: 'hover', target })
export const fill = (target: Target, text: string): Step => ({ do: 'fill', target, text })
export const press = (key: string): Step => ({ do: 'press', key })
export const type = (text: string): Step => ({ do: 'type', text })
export const open = (path: string): Step => ({ do: 'open', path })
export const wait = (ms: number): Step => ({ do: 'wait', ms })
export const wheel = (target: Target, dy: number): Step => ({ do: 'wheel', target, dy })
export const mouse = (x: number, y: number): Step => ({ do: 'mouse', x, y })
export const rightClick = (target: Target): Step => ({ do: 'rightClick', target })
export const hold = (target: Target): Step => ({ do: 'hold', target })
export const release = (): Step => ({ do: 'release' })
export const drag = (from: Target, to: Target): Step => ({ do: 'drag', from, to })
export const back = (): Step => ({ do: 'back' })
export const reload = (): Step => ({ do: 'reload' })
/** `count` presses of Tab, each its own capture. */
export const tabs = (count: number): Array<Step> =>
	Array.from({ length: count }, () => press('Tab'))

export function describeStep(step: Step): string {
	const name = (target: Target) =>
		typeof target === 'string' ? `"${target}"` : JSON.stringify(target)
	switch (step.do) {
		case 'click':
		case 'hover':
		case 'rightClick':
		case 'hold':
			return `${step.do} ${name(step.target)}`
		case 'release':
		case 'back':
		case 'reload':
			return step.do
		case 'drag':
			return `drag ${name(step.from)} to ${name(step.to)}`
		case 'fill':
			return `fill ${name(step.target)} with "${step.text}"`
		case 'press':
			return `press ${step.key}`
		case 'type':
			return `type "${step.text}"`
		case 'open':
			return `open ${step.path}`
		case 'wait':
			return `wait ${step.ms}ms`
		case 'wheel':
			return `wheel ${step.dy} over ${name(step.target)}`
		case 'mouse':
			return `mouse to ${step.x},${step.y}`
	}
}

/** The one visible element `target` names. Several, or none, is the state's failure. */
async function resolve(page: Page, target: Target): Promise<Locator> {
	let locator: Locator
	let nth: number | undefined
	if (typeof target === 'string') locator = page.getByText(target, { exact: true })
	else if ('role' in target) {
		locator = page.getByRole(target.role, { name: target.name, exact: true })
		nth = target.nth
	} else if ('label' in target) locator = page.getByLabel(target.label, { exact: true })
	else if ('placeholder' in target)
		locator = page.getByPlaceholder(target.placeholder, { exact: true })
	else {
		locator = page.getByText(target.text, { exact: true })
		nth = target.nth
	}
	locator = locator.filter({ visible: true })
	const count = await locator.count()
	if (nth !== undefined) {
		if (nth >= count) throw new Error(`${JSON.stringify(target)}: only ${count} visible`)
		return locator.nth(nth)
	}
	if (count !== 1) throw new Error(`${JSON.stringify(target)}: ${count} visible, expected 1`)
	return locator
}

/**
 * Where a pointer lands on `target`: the middle of its box, as a person aims. Off screen is the
 * state's failure: a person scrolls first, so the state does too, with `wheel`.
 */
async function center(page: Page, target: Target): Promise<{ x: number; y: number }> {
	const box = await (await resolve(page, target)).boundingBox()
	if (!box) throw new Error(`${JSON.stringify(target)} has no box`)
	const x = box.x + box.width / 2
	const y = box.y + box.height / 2
	const viewport = page.viewportSize()!
	if (x < 0 || y < 0 || x >= viewport.width || y >= viewport.height) {
		throw new Error(`${JSON.stringify(target)} is off screen; scroll to it with wheel first`)
	}
	return { x, y }
}

export interface Controls {
	goto(path: string): Promise<void>
	reload(): Promise<void>
	tick(ms: number): Promise<void>
}

/**
 * Runs one step with real pointer and keyboard input. Playwright's own actions wait on animation
 * frames, which the paused clock holds, so the harness moves the mouse itself.
 */
export async function run(page: Page, step: Step, controls: Controls): Promise<void> {
	switch (step.do) {
		case 'click': {
			const { x, y } = await center(page, step.target)
			await page.mouse.click(x, y)
			return
		}
		case 'hover': {
			const { x, y } = await center(page, step.target)
			await page.mouse.move(x, y)
			return
		}
		case 'fill': {
			const { x, y } = await center(page, step.target)
			await page.mouse.click(x, y)
			await page.keyboard.press('ControlOrMeta+A')
			if (step.text === '') await page.keyboard.press('Backspace')
			else await page.keyboard.type(step.text)
			return
		}
		case 'press':
			return page.keyboard.press(step.key)
		case 'type':
			return page.keyboard.type(step.text)
		case 'open':
			return controls.goto(step.path)
		case 'wait':
			for (let left = step.ms; left > 0; left -= 50) await controls.tick(Math.min(50, left))
			return
		case 'wheel': {
			const { x, y } = await center(page, step.target)
			await page.mouse.move(x, y)
			await page.mouse.wheel(0, step.dy)
			return
		}
		case 'mouse':
			return page.mouse.move(step.x, step.y)
		case 'rightClick': {
			const { x, y } = await center(page, step.target)
			await page.mouse.click(x, y, { button: 'right' })
			return
		}
		case 'hold': {
			const { x, y } = await center(page, step.target)
			await page.mouse.move(x, y)
			await page.mouse.down()
			return
		}
		case 'release':
			return page.mouse.up()
		case 'drag': {
			const from = await center(page, step.from)
			const to = await center(page, step.to)
			await page.mouse.move(from.x, from.y)
			await page.mouse.down()
			// In pieces, with time between, as drag libraries wait for movement past a threshold.
			for (let piece = 1; piece <= 10; piece++) {
				await page.mouse.move(
					from.x + ((to.x - from.x) * piece) / 10,
					from.y + ((to.y - from.y) * piece) / 10,
				)
				await controls.tick(16)
			}
			await page.mouse.up()
			return
		}
		case 'back':
			await page.evaluate(() => history.back())
			return
		case 'reload':
			return controls.reload()
	}
}
