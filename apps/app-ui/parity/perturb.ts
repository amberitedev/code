// Small changes `--sensitivity` plants in one side, one kind of difference each. The harness is
// only trusted while it catches every one of them.

import { type Area, PAGE_AREA } from './session.ts'

export interface Perturbation {
	readonly name: string
	/** Runs in the page before the App, from an init script. */
	readonly script: string
	/** Planted outside the judged area, so it must not be caught. */
	readonly outside?: boolean
}

/**
 * Runs `body` in the first animation frame after the harness shows the page with the App drawn,
 * as a difference in the UI would: nothing starts a transition or takes focus while it is hidden.
 * `body` sees the judged area's element as `root`.
 */
const once = (selector: string, body: string) => `(() => {
	const ready = () =>
		document.body &&
		document.body.querySelectorAll('*').length > 40 &&
		document.querySelector(${JSON.stringify(selector)}) &&
		getComputedStyle(document.documentElement).display !== 'none'
	const go = () => { const root = document.querySelector(${JSON.stringify(selector)}); ${body} }
	const frame = () => (ready() ? go() : requestAnimationFrame(frame))
	requestAnimationFrame(frame)
})()`

const localBase = `new URLSearchParams(location.hash.slice(1)).get('local') || sessionStorage.getItem('amberite:local')`

/** One change of each kind, planted inside the judged area where it lands in the document. */
export function perturbations(area: Area): ReadonlyArray<Perturbation> {
	const root = area === 'page' ? PAGE_AREA.box : '#app'
	const css = (rule: string) =>
		once(
			root,
			`const style = document.createElement('style'); style.textContent = ${JSON.stringify(rule)}; document.head.append(style)`,
		)
	return [
		{ name: 'a style no pixel shows', script: css(`${root} { text-underline-offset: 1px }`) },
		{
			name: 'one region a shade lighter',
			script: css(`${root} > * > *:first-child { opacity: 0.996 }`),
		},
		{
			name: 'one region a pixel lower',
			script: css(`${root} > * > *:first-child { translate: 0 1px }`),
		},
		{
			name: 'one more text node',
			script: once(root, `root.append(document.createTextNode('x'))`),
		},
		{
			name: 'one more request',
			script: `(() => { const base = ${localBase}; if (base) fetch(base + '/parity-planted').catch(() => {}) })()`,
		},
		{
			name: 'one more request, a second later',
			script: `(() => { const base = ${localBase}; if (base) setTimeout(() => fetch(base + '/parity-planted-late').catch(() => {}), 1000) })()`,
		},
		{
			name: 'focus moved',
			script: once(
				root,
				`const target = root.querySelector('button, a[href], input'); if (target) target.focus()`,
			),
		},
		{
			name: 'one accessible name changed',
			script: once(
				root,
				`const target = root.querySelector('button'); if (target) target.setAttribute('aria-label', 'planted')`,
			),
		},
		{
			// Leaves no trace in any computed style once it ends: only the animation record shows it.
			name: 'one transition that ends where it started',
			script: once(
				root,
				`root.style.opacity = '0.999'; getComputedStyle(root).opacity; root.style.transition = 'opacity 80ms'; root.style.opacity = ''; root.addEventListener('transitionend', () => { root.style.transition = '' }, { once: true })`,
			),
		},
		{
			name: 'one animation that changes nothing',
			script: once(root, `root.animate([{ opacity: 1 }, { opacity: 1 }], 100)`),
		},
		{
			name: 'one request sent twice',
			script: `(() => {
				const base = ${localBase}
				const original = window.fetch
				let sent = false
				window.fetch = function (input, init) {
					const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
					const method = (init && init.method) || (input instanceof Request ? input.method : 'GET')
					if (!sent && base && url.startsWith(base) && method === 'GET') {
						sent = true
						original(url).catch(() => {})
					}
					return original.call(this, input, init)
				}
			})()`,
		},
		{ name: 'one console error', script: once(root, `console.error('planted')`) },
		{ name: 'one stored value', script: once(root, `localStorage.setItem('parity-planted', '1')`) },
		{
			name: 'one more history entry',
			script: once(root, `history.pushState(history.state, '', location.href)`),
		},
		{
			name: 'one hidden element',
			script: once(
				root,
				`const extra = document.createElement('span'); extra.hidden = true; root.append(extra)`,
			),
		},
		...(area === 'page'
			? [
					// What a page teleports out of the app root, such as a modal, is part of its area.
					{
						name: 'one more teleported element',
						script: once(
							root,
							`const extra = document.createElement('div'); extra.innerHTML = '<button>planted</button>'; document.body.append(extra)`,
						),
					},
					// A shell that differs: a button in the app root over everything left of the page.
					{
						name: 'a change outside the page area',
						outside: true,
						script: once(
							root,
							`const mark = document.createElement('div'); mark.style.cssText = 'position: fixed; z-index: 99999; left: 0; top: 0; height: 100vh; background: red; width: ' + root.getBoundingClientRect().left + 'px'; mark.innerHTML = '<button>planted</button>'; document.getElementById('app').append(mark)`,
						),
					},
				]
			: []),
	]
}
