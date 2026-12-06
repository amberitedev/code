// The steps a state takes, found by what a user sees, so one script drives both UIs.

import type { Locator, Page } from 'playwright'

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

export interface State {
	/** Unique, and the folder its captures go in. */
	readonly name: string
	/** A fixture in `packages/fixtures/fixtures`. */
	readonly fixture: string
	/** Which App's tab, by account name. */
	readonly app: string
	readonly path: string
	readonly steps?: ReadonlyArray<Step>
	/**
	 * A step changes what the App, a Core or the backend holds, so each side runs on a freshly
	 * applied fixture instead of one after the other.
	 */
	readonly writes?: boolean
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

export function describeStep(step: Step): string {
	const name = (target: Target) =>
		typeof target === 'string' ? `"${target}"` : JSON.stringify(target)
	switch (step.do) {
		case 'click':
		case 'hover':
			return `${step.do} ${name(step.target)}`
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

/** Where a pointer lands on `target`: the middle of its box, as a person aims. */
async function center(page: Page, target: Target): Promise<{ x: number; y: number }> {
	const box = await (await resolve(page, target)).boundingBox()
	if (!box) throw new Error(`${JSON.stringify(target)} has no box`)
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

/**
 * Runs one step with real pointer and keyboard input. Playwright's own actions wait on animation
 * frames, which the paused clock holds, so the harness moves the mouse itself.
 */
export async function run(
	page: Page,
	step: Step,
	goto: (path: string) => Promise<void>,
	tick: (ms: number) => Promise<void>,
): Promise<void> {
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
			await page.keyboard.type(step.text)
			return
		}
		case 'press':
			return page.keyboard.press(step.key)
		case 'type':
			return page.keyboard.type(step.text)
		case 'open':
			return goto(step.path)
		case 'wait':
			for (let left = step.ms; left > 0; left -= 50) await tick(Math.min(50, left))
			return
		case 'wheel': {
			const { x, y } = await center(page, step.target)
			await page.mouse.move(x, y)
			await page.mouse.wheel(0, step.dy)
			return
		}
		case 'mouse':
			return page.mouse.move(step.x, step.y)
	}
}
