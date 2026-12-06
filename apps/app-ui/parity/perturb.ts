// Small changes `--sensitivity` plants in one side, one kind of difference each. The harness is
// only trusted while it catches every one of them.

export interface Perturbation {
	readonly name: string
	/** Runs in the page before the App, from an init script. */
	readonly script: string
}

/** Runs `body` once the App has drawn its first screen of elements. */
const once = (body: string) => `(() => {
	const ready = () => document.body && document.body.querySelectorAll('*').length > 40
	const go = () => { ${body} }
	const watch = () => {
		if (ready()) return go()
		const observer = new MutationObserver(() => {
			if (!ready()) return
			observer.disconnect()
			go()
		})
		observer.observe(document.documentElement, { childList: true, subtree: true })
	}
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch)
	else watch()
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
		name: 'one transition that ends where it started',
		script: once(
			`const app = document.getElementById('app'); app.style.opacity = '0.999'; getComputedStyle(app).opacity; app.style.transition = 'opacity 80ms'; app.style.opacity = ''`,
		),
	},
	{
		name: 'one hidden element',
		script: once(
			`const extra = document.createElement('span'); extra.hidden = true; document.body.append(extra)`,
		),
	},
]
