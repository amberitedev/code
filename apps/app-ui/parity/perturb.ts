// Small changes `--sensitivity` plants in one side, one kind of difference each. The harness is
// only trusted while it catches every one of them.

export interface Perturbation {
	readonly name: string
	/** Runs in the page before the App, from an init script. */
	readonly script: string
}

/**
 * Runs `body` in the first animation frame after the harness shows the page with the App drawn,
 * as a difference in the UI would: nothing starts a transition or takes focus while it is hidden.
 */
const once = (body: string) => `(() => {
	const ready = () =>
		document.body &&
		document.body.querySelectorAll('*').length > 40 &&
		getComputedStyle(document.documentElement).display !== 'none'
	const go = () => { ${body} }
	const frame = () => (ready() ? go() : requestAnimationFrame(frame))
	requestAnimationFrame(frame)
})()`

const css = (rule: string) =>
	once(
		`const style = document.createElement('style'); style.textContent = ${JSON.stringify(rule)}; document.head.append(style)`,
	)

const localBase = `new URLSearchParams(location.hash.slice(1)).get('local') || sessionStorage.getItem('amberite:local')`

export const PERTURBATIONS: ReadonlyArray<Perturbation> = [
	{ name: 'a style no pixel shows', script: css('#app { text-underline-offset: 1px }') },
	{
		name: 'one region a shade lighter',
		script: css('#app > * > *:first-child { opacity: 0.996 }'),
	},
	{
		name: 'one region a pixel lower',
		script: css('#app > * > *:first-child { translate: 0 1px }'),
	},
	{
		name: 'one more text node',
		script: once(`document.body.append(document.createTextNode('x'))`),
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
			`const target = document.querySelector('button, a[href], input'); if (target) target.focus()`,
		),
	},
	{
		name: 'one accessible name changed',
		script: once(
			`const target = document.querySelector('button'); if (target) target.setAttribute('aria-label', 'planted')`,
		),
	},
	{
		// Leaves no trace in any computed style once it ends: only the animation record shows it.
		name: 'one transition that ends where it started',
		script: once(
			`const app = document.getElementById('app'); app.style.opacity = '0.999'; getComputedStyle(app).opacity; app.style.transition = 'opacity 80ms'; app.style.opacity = ''; app.addEventListener('transitionend', () => { app.style.transition = '' }, { once: true })`,
		),
	},
	{
		name: 'one animation that changes nothing',
		script: once(`document.body.animate([{ opacity: 1 }, { opacity: 1 }], 100)`),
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
	{ name: 'one console error', script: once(`console.error('planted')`) },
	{ name: 'one stored value', script: once(`localStorage.setItem('parity-planted', '1')`) },
	{
		name: 'one more history entry',
		script: once(`history.pushState(history.state, '', location.href)`),
	},
	{
		name: 'one hidden element',
		script: once(
			`const extra = document.createElement('span'); extra.hidden = true; document.body.append(extra)`,
		),
	},
]
