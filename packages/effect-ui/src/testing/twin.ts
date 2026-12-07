// Renders a port next to its Vue original in one page and fails unless both show the same DOM and
// computed styles, at first and after each step. How to use it: apps/app-ui/PORTING.md.
import '../../../../apps/app-ui/src/styles.css'

import englishUi from '@modrinth/ui/src/locales/en-US/index.json'
import { I18N_INJECTION_KEY } from '@modrinth/ui/src/providers/i18n.ts'
import { Effect, Fiber, Layer, Schema, type Scope } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import type { View } from 'effect/ui'
import { BrowserHost, Html } from 'effect/ui/html'
import IntlMessageFormat from 'intl-messageformat'
import { userEvent } from 'vite-plus/test/browser'
import { type App, type Component, createApp, h as vh, nextTick, ref, type VNodeChild } from 'vue'

import { buildLocaleMessages, FALLBACK_LOCALE, makeVIntl } from '../composables/i18n.ts'
import { I18n } from '../providers/i18n.ts'
import OldTooltips from './OldTooltips.vue'

/** One interaction, run on the element its selector matches inside each side. */
export type TwinStep =
	| { readonly hover: string }
	| { readonly unhover: string }
	| { readonly click: string }
	| { readonly type: string; readonly text: string }

export interface TwinOptions {
	readonly vue: {
		readonly component: Component
		readonly props?: object
		/** A string is a text slot, as `<Button>Save</Button>` writes it. A scoped slot takes its props. */
		readonly slots?: Readonly<Record<string, string | ((props: never) => VNodeChild)>>
		/** Installs what else the original needs, such as a router. English i18n and `v-tooltip` are already there. */
		readonly setup?: (app: App) => unknown
	}
	/** Messages are plain strings, which the twin ignores: `.on('click', 'clicked')`. */
	readonly effect: (
		h: Html.H<string>,
	) => View.Content<string, AtomRegistry.AtomRegistry | Scope.Scope>
	readonly steps?: ReadonlyArray<TwinStep>
	/** Each side's width in pixels. */
	readonly width?: number
}

/** For a port that needs services: `layer` gives them, such as fakes of its Commands. */
export interface TwinOptionsWith<R> extends Omit<TwinOptions, 'effect'> {
	readonly effect: (
		h: Html.H<string>,
	) => View.Content<string, R | AtomRegistry.AtomRegistry | Scope.Scope>
	readonly layer: Layer.Layer<R>
}

type Side = 'vue' | 'effect'

interface Snap {
	readonly tag: string
	readonly text?: string
	readonly attributes: Readonly<Record<string, string>>
	readonly classes: ReadonlyArray<string>
	readonly box: string
	readonly style: Readonly<Record<string, string>>
	readonly children: ReadonlyArray<Snap>
}

// The App's theme (apps/app-ui/index.html).
document.documentElement.classList.add('cocoa-mode')

const english = buildLocaleMessages({ './ui/en-US/index.json': { default: englishUi } })
const registry = AtomRegistry.make()
registry.set(I18n.atom, makeVIntl(FALLBACK_LOCALE, english))
const effectServices = Layer.succeed(AtomRegistry.AtomRegistry, registry)

// As the old App's vue-i18n answered: the ICU message for an id, or the id when there is none.
const installI18n = (app: App) => {
	const messages = english[FALLBACK_LOCALE] ?? {}
	app.provide(I18N_INJECTION_KEY, {
		locale: ref(FALLBACK_LOCALE),
		t: (key, values) => {
			const message = messages[key]
			if (message === undefined) return key
			try {
				return String(new IntlMessageFormat(message, FALLBACK_LOCALE).format<unknown>(values))
			} catch {
				return message
			}
		},
		setLocale: () => {},
	})
}

// Where the pointer rests between twins, so no element starts hovered.
const parking = document.body.appendChild(document.createElement('div'))
parking.style.cssText =
	'position: fixed; left: 0; top: 0; width: 8px; height: 8px; z-index: 2147483647'

// Every computed property but custom ones, which only matter through the ones they feed.
const PROPERTIES = Array.from(getComputedStyle(document.documentElement)).filter(
	(name) => !name.startsWith('--'),
)
const BOOLEAN_ATTRIBUTES = new Set([
	'disabled',
	'readonly',
	'required',
	'hidden',
	'open',
	'checked',
])

const round = (n: number) => Math.round(n * 64) / 64
const boxOf = (rect: DOMRect, origin: DOMRect) =>
	`${round(rect.x - origin.x)},${round(rect.y - origin.y)} ${round(rect.width)}x${round(rect.height)}`
const styleOf = (style: CSSStyleDeclaration) =>
	Object.fromEntries(PROPERTIES.map((name) => [name, style.getPropertyValue(name)]))

const attributesOf = (element: Element) => {
	const out: Record<string, string> = {}
	for (const { name, value } of Array.from(element.attributes)) {
		if (name === 'class') continue
		// Effect UI writes SVG 2's `href` where an icon file had `xlink:href`.
		const key = name === 'xlink:href' ? 'href' : name
		out[key] =
			name === 'style' && (element instanceof HTMLElement || element instanceof SVGElement)
				? element.style.cssText
				: BOOLEAN_ATTRIBUTES.has(name)
					? ''
					: value
	}
	if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
		out['.value'] = element.value
	}
	if (element instanceof HTMLInputElement) out['.checked'] = String(element.checked)
	return out
}

const snapChildren = (parent: Element, origin: DOMRect): Array<Snap> => {
	const out: Array<Snap> = []
	const preserve = /^(pre|pre-wrap|pre-line|break-spaces)$/.test(
		getComputedStyle(parent).whiteSpace,
	)
	// Adjacent text reads as one run: frameworks split text around their comment anchors.
	let run: Array<Node> = []
	const flush = () => {
		const [first, last] = [run[0], run.at(-1)]
		if (!first || !last) return
		const range = document.createRange()
		range.setStartBefore(first)
		range.setEndAfter(last)
		const raw = run.map((node) => node.textContent ?? '').join('')
		const text = preserve ? raw : raw.replace(/\s+/g, ' ')
		run = []
		// Whitespace that draws nothing is markup formatting.
		const drawn = range.getClientRects().length > 0
		if (text.trim() === '' && !drawn) return
		out.push({
			tag: '#text',
			text,
			attributes: {},
			classes: [],
			box: drawn ? boxOf(range.getBoundingClientRect(), origin) : '',
			style: {},
			children: [],
		})
	}
	for (const node of Array.from(parent.childNodes)) {
		if (node.nodeType === Node.TEXT_NODE) run.push(node)
		else if (node instanceof Element) {
			flush()
			out.push(snap(node, origin))
		}
	}
	flush()
	return out
}

const pseudo = (element: Element, name: '::before' | '::after'): Array<Snap> => {
	const style = getComputedStyle(element, name)
	const content = style.getPropertyValue('content')
	if (content === 'none' || content === 'normal' || content === '') return []
	return [{ tag: name, attributes: {}, classes: [], box: '', style: styleOf(style), children: [] }]
}

const snap = (element: Element, origin: DOMRect): Snap => ({
	tag: element.tagName.toLowerCase(),
	attributes: attributesOf(element),
	classes: Array.from(element.classList),
	// An element with no boxes (display none or contents) reports the viewport origin, not a place.
	box: element.getClientRects().length === 0 ? '' : boxOf(element.getBoundingClientRect(), origin),
	style: styleOf(getComputedStyle(element)),
	children: [
		...pseudo(element, '::before'),
		...snapChildren(element, origin),
		...pseudo(element, '::after'),
	],
})

// A side's own styles are on while it is read and the other side's are off, so a rule the port
// forgot can't come from the original's copy. The App's global CSS is on for both.
const ownerOf = (id: string): Side | 'both' =>
	id.endsWith('/apps/app-ui/src/styles.css')
		? 'both'
		: id.includes('/packages/effect-ui/src/')
			? 'effect'
			: 'vue'
const useStyles = (side: Side | 'both') => {
	for (const style of Array.from(document.querySelectorAll('style[data-vite-dev-id]'))) {
		if (!(style instanceof HTMLStyleElement) || !style.sheet) continue
		const owner = ownerOf(style.dataset.viteDevId ?? '')
		style.sheet.disabled = side !== 'both' && owner !== 'both' && owner !== side
	}
}

/** Reads a side as it rests: transitions and animations jump to their end. */
const capture = async (side: Side, root: HTMLElement) => {
	useStyles(side)
	// Switching stylesheets can expose a different @font-face; let it load before measuring boxes.
	root.getBoundingClientRect()
	await document.fonts.ready
	for (const animation of root.getAnimations({ subtree: true })) {
		try {
			animation.finish()
		} catch {
			// An infinite animation has no end: both sides hold its first frame.
			animation.pause()
			animation.currentTime = 0
		}
	}
	return snapChildren(root, root.getBoundingClientRect())
}

const describe = (snap: Snap) => {
	if (snap.tag.startsWith('#') || snap.tag.startsWith('::')) return snap.tag
	if (snap.classes.length === 0) return `<${snap.tag}>`
	const more = snap.classes.length > 3 ? ' ...' : ''
	return `<${snap.tag} class="${snap.classes.slice(0, 3).join(' ')}${more}">`
}
const show = (value: string | undefined) => (value === undefined ? '(none)' : JSON.stringify(value))

/** Writes each differing node's path, then a line per difference. */
const compare = (
	vue: ReadonlyArray<Snap>,
	effect: ReadonlyArray<Snap>,
	path: string,
	out: Array<string>,
) => {
	const tags = (snaps: ReadonlyArray<Snap>) => snaps.map((snap) => snap.tag).join(', ')
	if (tags(vue) !== tags(effect)) {
		out.push(
			`${path || '(root)'} children`,
			`  vue:    [${tags(vue)}]`,
			`  effect: [${tags(effect)}]`,
		)
	}
	for (const [index, a] of vue.entries()) {
		const b = effect[index]
		if (b?.tag !== a.tag) continue
		const at = `${path}/${a.tag}[${index + 1}]`
		const lines: Array<string> = []
		if (a.text !== b.text) lines.push(`text: vue ${show(a.text)} | effect ${show(b.text)}`)
		for (const name of new Set([...Object.keys(a.attributes), ...Object.keys(b.attributes)])) {
			const [x, y] = [a.attributes[name], b.attributes[name]]
			if (x !== y) lines.push(`attribute ${name}: vue ${show(x)} | effect ${show(y)}`)
		}
		const onlyVue = a.classes.filter((name) => !b.classes.includes(name)).join(' ')
		const onlyEffect = b.classes.filter((name) => !a.classes.includes(name)).join(' ')
		if (onlyVue || onlyEffect) {
			lines.push(`classes: only vue ${show(onlyVue)} | only effect ${show(onlyEffect)}`)
		}
		for (const name of PROPERTIES) {
			const [x, y] = [a.style[name], b.style[name]]
			if (x !== y) lines.push(`style ${name}: vue ${show(x)} | effect ${show(y)}`)
		}
		if (a.box !== b.box) lines.push(`box (x,y wxh): vue ${a.box} | effect ${b.box}`)
		if (lines.length > 0) out.push(`${at} ${describe(a)}`, ...lines.map((line) => `  ${line}`))
		compare(a.children, b.children, at, out)
	}
}

const check = (when: string, vue: ReadonlyArray<Snap>, effect: ReadonlyArray<Snap>) => {
	const out: Array<string> = []
	compare(vue, effect, '', out)
	if (out.length === 0) return
	const shown = out.slice(0, 30)
	const more = out.length > shown.length ? [`... ${out.length - shown.length} more lines`] : []
	throw new Error(
		[`The port differs from the Vue original ${when}:`, ...shown, ...more].join('\n  '),
	)
}

const afterFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
// Vue patches on the next microtask, Effect UI on its scheduler: both have drawn two frames on.
// A font starts loading once text first needs it, and a side read before it lands is narrower.
const rendered = async () => {
	await nextTick()
	await afterFrame()
	await afterFrame()
	await document.fonts.ready
}

const selectorOf = (step: TwinStep) =>
	'hover' in step
		? step.hover
		: 'unhover' in step
			? step.unhover
			: 'click' in step
				? step.click
				: step.type
const act = (step: TwinStep, element: Element) =>
	'hover' in step
		? userEvent.hover(element)
		: 'unhover' in step
			? userEvent.unhover(element)
			: 'click' in step
				? userEvent.click(element)
				: userEvent.type(element, step.text)

const mountEffect = async <R>(
	root: HTMLElement,
	render: TwinOptionsWith<R>['effect'],
	layer: Layer.Layer<R>,
) => {
	const Twin = Html.component({
		name: 'Twin',
		props: Schema.Struct({}),
		model: Schema.Struct({}),
		message: Schema.String,
	}).make({ init: () => ({}), update: ($) => $.model, view: (h) => render(h) })
	const mounted = Promise.withResolvers<void>()
	const fiber = Effect.runFork(
		Effect.scoped(
			BrowserHost.mountEffect(Twin, {}, root).pipe(
				Effect.andThen(Effect.sync(() => mounted.resolve())),
				Effect.andThen(Effect.never),
			),
		).pipe(Effect.provide(Layer.merge(effectServices, layer))),
	)
	// A port that fails to mount rejects here instead of hanging.
	await Promise.race([mounted.promise, Effect.runPromise(Fiber.join(fiber))])
	return fiber
}

/**
 * Mounts the Vue original and the port side by side and throws, naming each differing node,
 * unless they match in tags, attributes (scope ids included), class sets, text, boxes and every
 * computed style: once mounted, and again after each step. A port that needs services gets them
 * from `layer`.
 */
export function twin(options: TwinOptions): Promise<void>
export function twin<R>(options: TwinOptionsWith<R>): Promise<void>
export async function twin<R>({
	vue,
	effect,
	layer,
	steps = [],
	width = 800,
}: Omit<TwinOptionsWith<R>, 'layer'> & { readonly layer?: Layer.Layer<R> }) {
	await userEvent.hover(parking)
	const area = () => {
		const root = document.body.appendChild(document.createElement('div'))
		// A containing block, so fixed elements stay inside their own side.
		root.style.cssText = `width: ${width}px; margin: 16px; transform: translate(0)`
		return root
	}
	const roots = { vue: area(), effect: area() }
	const slots = Object.fromEntries(
		Object.entries(vue.slots ?? {}).map(([name, slot]) => [
			name,
			typeof slot === 'string' ? () => slot : slot,
		]),
	)
	const app = createApp({
		render: () =>
			vh(OldTooltips, null, { default: () => vh(vue.component, { ...vue.props }, slots) }),
	})
	installI18n(app)
	await vue.setup?.(app)
	app.mount(roots.vue)
	// The overloads take a layer whenever `R` is not never.
	const fiber = await mountEffect(roots.effect, effect, layer ?? (Layer.empty as Layer.Layer<R>))
	try {
		await rendered()
		check('once mounted', await capture('vue', roots.vue), await capture('effect', roots.effect))
		for (const [index, step] of steps.entries()) {
			const name = `after step ${index + 1} ${JSON.stringify(step)}`
			// Each side is read right after its own step: the other side's moves the pointer away.
			const read = async (side: Side) => {
				const element = roots[side].querySelector(selectorOf(step))
				if (!element) throw new Error(`${name}: nothing on the ${side} side matches`)
				await act(step, element)
				await rendered()
				return capture(side, roots[side])
			}
			check(name, await read('vue'), await read('effect'))
		}
	} finally {
		useStyles('both')
		app.unmount()
		await Effect.runPromise(Fiber.interrupt(fiber))
		roots.vue.remove()
		roots.effect.remove()
	}
}
