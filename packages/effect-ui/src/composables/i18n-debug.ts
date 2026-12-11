import { Atom, type AtomRegistry } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

export interface RegistryEntry {
	key: string
	value: string
	defaultMessage?: string
	timestamp: number
}

/** The dev overlay's switches, which its panel and keyboard shortcuts toggle. */
export interface I18nDebugState {
	readonly enabled: boolean
	readonly keyReveal: boolean
	readonly panelOpen: boolean
}

export const i18nDebugAtom = Atom.make<I18nDebugState>({
	enabled: false,
	keyReveal: false,
	panelOpen: false,
}).pipe(Atom.keepAlive)

/** The overlay's switches as a shared key, the old `I18N_DEBUG_KEY` context's refs. */
export const I18nDebugKey = UiAtom.share(i18nDebugAtom, { name: 'I18nDebug' })

/** The messages formatted so far, by key. `register` notifies the runtime, as the old reactive Map. */
export interface I18nDebugRegistry {
	readonly entries: ReadonlyMap<string, RegistryEntry>
	readonly register: (entry: RegistryEntry) => void
	readonly subscribe: (listener: () => void) => () => void
}

export const makeI18nDebugRegistry = (): I18nDebugRegistry => {
	const entries = new Map<string, RegistryEntry>()
	const listeners = new Set<() => void>()
	return {
		entries,
		register: (entry) => {
			entries.set(entry.key, entry)
			for (const listener of listeners) listener()
		},
		subscribe: (listener) => {
			listeners.add(listener)
			return () => listeners.delete(listener)
		},
	}
}

/** What `initI18nDebugRuntime` reads: the window's atoms and the formatted messages. */
export interface I18nDebugContext {
	readonly atoms: AtomRegistry.AtomRegistry
	readonly registry: I18nDebugRegistry
}

export function buildCrowdinUrl(key: string, locale: string): string {
	return `https://crowdin.com/translate/modrinth-platform/all/en-${locale}?filter=basic&value=0&search_type=identifier&search=${encodeURIComponent(key)}`
}

/**
 * While the overlay is enabled, marks each translated text's element with `data-i18n-key`, shows
 * the key on hover, and listens for its shortcuts. Returns the function that stops it.
 */
export function initI18nDebugRuntime({ atoms, registry }: I18nDebugContext): () => void {
	let stopRuntime: (() => void) | undefined
	let enabled: boolean | undefined
	const keyReveal = () => atoms.get(i18nDebugAtom).keyReveal
	const stop = atoms.subscribe(
		i18nDebugAtom,
		(state) => {
			if (state.enabled === enabled) return
			enabled = state.enabled
			stopRuntime?.()
			stopRuntime = undefined
			if (!state.enabled) {
				document.body.classList.remove('i18n-debug')
				clearAllAnnotations()
				return
			}
			void import('@modrinth/assets/styles/i18n-debug.css')
			document.body.classList.add('i18n-debug')
			const stops = [
				startMutationObserver(registry, keyReveal),
				setupKeyTooltip(),
				registerKeyboardShortcuts(atoms),
			]
			stopRuntime = () => {
				for (const each of stops) each()
			}
		},
		{ immediate: true },
	)
	return () => {
		stop()
		stopRuntime?.()
		document.body.classList.remove('i18n-debug')
		clearAllAnnotations()
	}
}

function startMutationObserver(registry: I18nDebugRegistry, keyReveal: () => boolean) {
	let pending = false
	let frame: number | undefined

	const observer = new MutationObserver((mutations) => {
		if (pending || keyReveal()) return
		pending = true
		frame = requestAnimationFrame(() => {
			pending = false
			if (!keyReveal()) {
				processMutations(mutations, registry.entries)
			}
		})
	})

	observer.observe(document.body, {
		childList: true,
		subtree: true,
		characterData: true,
	})

	// Re-annotate whenever the registry grows (keys register after render)
	let annotateTimer: ReturnType<typeof setTimeout> | undefined
	let lastSize = 0
	const grew = () => {
		const size = registry.entries.size
		if (size <= lastSize || keyReveal()) return
		lastSize = size
		clearTimeout(annotateTimer)
		annotateTimer = setTimeout(() => annotateFullDocument(registry.entries), 200)
	}
	grew()
	const unsubscribe = registry.subscribe(grew)

	return () => {
		unsubscribe()
		observer.disconnect()
		if (frame !== undefined) cancelAnimationFrame(frame)
		clearTimeout(annotateTimer)
	}
}

const reverseLookupOf = (registry: ReadonlyMap<string, RegistryEntry>) => {
	const reverseLookup = new Map<string, string>()
	for (const [, entry] of registry) {
		if (entry.value) {
			reverseLookup.set(entry.value, entry.key)
		}
	}
	return reverseLookup
}

function processMutations(
	mutations: MutationRecord[],
	registry: ReadonlyMap<string, RegistryEntry>,
) {
	const reverseLookup = reverseLookupOf(registry)
	if (reverseLookup.size === 0) return

	for (const mutation of mutations) {
		if (mutation.type === 'childList') {
			for (const node of mutation.addedNodes) {
				if (node instanceof Element) {
					annotateTextNodes(node, reverseLookup)
				} else if (node instanceof Text) {
					annotateTextNode(node, reverseLookup)
				}
			}
			for (const node of mutation.removedNodes) {
				if (node instanceof Element) {
					clearStaleAttributes(node)
				}
			}
		} else if (mutation.type === 'characterData') {
			if (mutation.target instanceof Text) {
				annotateTextNode(mutation.target, reverseLookup)
			}
		}
	}
}

function annotateTextNodes(element: Element, reverseLookup: Map<string, string>) {
	if (element.closest('.i18n-debug-panel')) return

	const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (node instanceof Text) annotateTextNode(node, reverseLookup)
	}
}

function annotateTextNode(node: Text, reverseLookup: Map<string, string>) {
	const parent = node.parentElement
	if (!parent || parent.closest('.i18n-debug-panel')) return

	const text = node.textContent?.trim()
	if (!text) return

	const key = reverseLookup.get(text)
	if (key) {
		parent.setAttribute('data-i18n-key', key)
	}
}

export function clearAllAnnotations() {
	document.querySelectorAll('[data-i18n-key]').forEach((el) => {
		el.removeAttribute('data-i18n-key')
	})
}

export function hideKeyTooltip() {
	const tooltip = document.querySelector<HTMLElement>('.i18n-key-tooltip')
	if (tooltip) tooltip.style.display = 'none'
}

function clearStaleAttributes(element: Element) {
	if (element.hasAttribute('data-i18n-key')) {
		element.removeAttribute('data-i18n-key')
	}
	for (const child of element.querySelectorAll('[data-i18n-key]')) {
		child.removeAttribute('data-i18n-key')
	}
}

export function annotateFullDocument(registry: ReadonlyMap<string, RegistryEntry>) {
	const reverseLookup = reverseLookupOf(registry)
	if (reverseLookup.size === 0) return
	annotateTextNodes(document.body, reverseLookup)
}

function setupKeyTooltip() {
	const tooltip = document.createElement('div')
	tooltip.className = 'i18n-key-tooltip'
	tooltip.style.display = 'none'
	document.body.appendChild(tooltip)

	let activeTarget: Element | null = null

	function positionTooltip() {
		if (!activeTarget) return
		const rect = activeTarget.getBoundingClientRect()
		const tooltipRect = tooltip.getBoundingClientRect()
		let top = rect.top - tooltipRect.height - 6
		if (top < 4) top = rect.bottom + 6
		let left = rect.left
		if (left + tooltipRect.width > window.innerWidth - 4) {
			left = window.innerWidth - tooltipRect.width - 4
		}
		tooltip.style.top = `${top}px`
		tooltip.style.left = `${left}px`
	}

	const listeners = new AbortController()
	const { signal } = listeners
	const keyed = (target: EventTarget | null) =>
		target instanceof Element ? target.closest('[data-i18n-key]') : null

	document.body.addEventListener(
		'mouseover',
		(e) => {
			const target = keyed(e.target)
			const key = target?.getAttribute('data-i18n-key')
			if (!target || !key) return
			activeTarget = target
			tooltip.textContent = key
			tooltip.style.display = ''
			positionTooltip()
		},
		{ signal },
	)

	document.body.addEventListener(
		'mouseout',
		(e) => {
			const target = keyed(e.target)
			if (!target) return
			if (keyed(e.relatedTarget) === target) return
			activeTarget = null
			tooltip.style.display = 'none'
		},
		{ signal },
	)

	document.addEventListener('scroll', () => positionTooltip(), {
		capture: true,
		passive: true,
		signal,
	})

	return () => {
		listeners.abort()
		tooltip.remove()
	}
}

function registerKeyboardShortcuts(atoms: AtomRegistry.AtomRegistry) {
	const listeners = new AbortController()
	document.addEventListener(
		'keydown',
		(e) => {
			// Use Cmd on macOS, Ctrl on other platforms
			const mod = e.metaKey || e.ctrlKey
			if (!mod || !e.shiftKey) return

			if (e.code === 'Period') {
				e.preventDefault()
				atoms.update(i18nDebugAtom, (state) => ({ ...state, panelOpen: !state.panelOpen }))
			} else if (e.code === 'KeyK') {
				e.preventDefault()
				atoms.update(i18nDebugAtom, (state) => ({ ...state, keyReveal: !state.keyReveal }))
			}
		},
		{ signal: listeners.signal },
	)
	return () => listeners.abort()
}
