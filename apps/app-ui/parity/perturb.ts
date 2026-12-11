// Small changes `--sensitivity` plants in one side, one kind of difference each. The harness is
// only trusted while it catches every one of them.

import { SHELL_ONLY, shellOnly } from './compare.ts'
import { type Area, PAGE_AREA, type WireCall } from './session.ts'

export interface Perturbation {
	readonly name: string
	/** Runs in the page before the App, from an init script. */
	readonly script: string
	/** Planted outside the judged area, so it must not be caught. */
	readonly outside?: boolean
	/** Planted only on a state whose clean run sends this: elsewhere there is nothing to catch. */
	readonly needs?: (wire: ReadonlyArray<WireCall>) => boolean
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

/**
 * Leaves the first request or socket message matching `match`, about `call`, out of the record.
 * `match` may ask `shellOnly(call)`.
 */
const dropWire = (match: string) => `(() => {
	const shell = ${JSON.stringify(SHELL_ONLY.wire.map((pattern) => pattern.source))}.map((source) => new RegExp(source))
	const shellOnly = (call) => {
		const line = call.method + ' ' + call.url + (call.body ? ' ' + call.body : '')
		return shell.some((pattern) => pattern.test(line))
	}
	const take = window.__fake.takeWire
	let dropped = false
	window.__fake.takeWire = () => take().filter((call) => {
		if (dropped || !(${match})) return true
		dropped = true
		return false
	})
})()`

const localBase = `new URLSearchParams(location.hash.slice(1)).get('local') || sessionStorage.getItem('amberite:local')`

/** One change of each kind, planted inside the judged area where it lands in the document. */
export function perturbations(area: Area): ReadonlyArray<Perturbation> {
	const page = area === 'page'
	const root = page ? PAGE_AREA.box : '#app'
	// What a page state lets the old shell alone write.
	const ownWrite = page ? `call.method !== 'GET' && !shellOnly(call)` : `call.method !== 'GET'`
	const shellStorage = page ? SHELL_ONLY.storage : []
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
		{
			// Sent, so the App goes on as before, but never recorded.
			name: 'one write missing',
			script: dropWire(ownWrite),
			needs: (wire) => wire.some((call) => call.method !== 'GET' && !(page && shellOnly(call))),
		},
		{ name: 'one console error', script: once(root, `console.error('planted')`) },
		{ name: 'one stored value', script: once(root, `localStorage.setItem('parity-planted', '1')`) },
		{
			name: 'one stored value missing',
			script: `(() => {
				const shell = ${JSON.stringify(shellStorage)}
				const original = Storage.prototype.setItem
				let dropped = false
				Storage.prototype.setItem = function (key, value) {
					const where = this === sessionStorage ? 'session ' : 'local '
					if (!dropped && !shell.includes(where + key)) {
						dropped = true
						return
					}
					return original.call(this, key, value)
				}
			})()`,
		},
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
		...(page
			? [
					// What a page teleports out of the app root, such as a modal, is part of its area.
					{
						name: 'one more teleported element',
						script: once(
							root,
							`const extra = document.createElement('div'); extra.innerHTML = '<button>planted</button>'; document.body.append(extra)`,
						),
					},
					{
						name: 'one more element in the sidebar teleport target',
						script: once(
							root,
							`document.getElementById('sidebar-teleport-target').append(document.createElement('div'))`,
						),
					},
					// The old shell's own writes, which the new UI's page may leave out.
					{
						name: 'a shell-only write missing',
						outside: true,
						script: dropWire(`shellOnly(call)`),
						needs: (wire: ReadonlyArray<WireCall>) => wire.some(shellOnly),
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
