// Runs in the page before Modrinth App: the browser side of Tauri. What only a window can answer is
// answered here, and every other command goes to the dev server.

type Callback = (message: unknown) => void
type Args = Record<string, unknown>

const callbacks = new Map<number, Callback>()
const listeners = new Map<string, Set<number>>()
let lastCallback = 0
let events: { readonly channel: number; sent: number } | undefined

const run = (id: number, message: unknown) => callbacks.get(id)?.(message)

const inPage: Record<string, (args: Args) => unknown> = {
	initialize_state: ({ events: channel }) => {
		events = { channel: Number(String(channel).replace('__CHANNEL__:', '')), sent: 0 }
		return null
	},
	'plugin:event|listen': ({ event, handler }) => {
		const name = String(event)
		listeners.set(name, (listeners.get(name) ?? new Set()).add(Number(handler)))
		return handler
	},
	'plugin:event|unlisten': ({ event, eventId }) => {
		listeners.get(String(event))?.delete(Number(eventId))
	},
	'plugin:event|emit': ({ event, payload }) => {
		for (const id of listeners.get(String(event)) ?? []) run(id, { event, id, payload })
	},
	'plugin:app|name': () => 'Modrinth App',
	'plugin:opener|open_url': ({ url }) => {
		window.open(String(url), '_blank', 'noopener')
	},
	'plugin:dialog|ask': ({ message }) => window.confirm(String(message)),
	'plugin:dialog|confirm': ({ message }) => window.confirm(String(message)),
	'plugin:dialog|message': ({ message }) => window.alert(String(message)),
	'plugin:window|scale_factor': () => window.devicePixelRatio,
	'plugin:window|inner_size': () => ({ width: window.innerWidth, height: window.innerHeight }),
}
/** Window chrome, file pickers and updates have no meaning in a tab: `is_…` is false, the rest nothing. */
const TAB_HAS_NONE =
	/^plugin:(?:event|window|webview|window-state|dialog|opener|updater|deep-link)\|/

async function invoke(command: string, args: Args = {}): Promise<unknown> {
	const answer = inPage[command]
	// Tauri serializes arguments, which is what turns a Channel into the id we look for above.
	const sent = JSON.stringify(args, (_, value: unknown) => {
		if (value instanceof ArrayBuffer) return [...new Uint8Array(value)]
		return value instanceof Uint8Array ? [...value] : value
	})
	if (answer) return answer(JSON.parse(sent) as Args)
	if (TAB_HAS_NONE.test(command)) return command.includes('|is_') ? false : null

	const response = await fetch(`/__dev/invoke/${encodeURIComponent(command)}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: sent,
	})
	const result: unknown = await response.json()
	if (!response.ok) throw result
	return result
}

const label = 'main'
Object.assign(window, {
	__TAURI_INTERNALS__: {
		invoke,
		callbacks,
		runCallback: run,
		transformCallback: (callback: Callback, once = false) => {
			const id = ++lastCallback
			callbacks.set(id, (message) => {
				if (once) callbacks.delete(id)
				callback(message)
			})
			return id
		},
		unregisterCallback: (id: number) => callbacks.delete(id),
		convertFileSrc: (path: string) =>
			/^(?:https?|data|blob):/.test(path) ? path : `/__dev/file?path=${encodeURIComponent(path)}`,
		metadata: { currentWindow: { label }, currentWebview: { windowLabel: label, label } },
		plugins: { path: { sep: '/', delimiter: ':' } },
	},
	__TAURI_EVENT_PLUGIN_INTERNALS__: {
		unregisterListener: (event: string, id: number) => listeners.get(event)?.delete(id),
	},
	__TAURI_OS_PLUGIN_INTERNALS__: {
		eol: '\n',
		platform: 'windows',
		version: '10.0.0',
		family: 'windows',
		os_type: 'windows',
		arch: 'x86_64',
		exe_extension: 'exe',
	},
})

import.meta.hot?.on('modrinth-ui:event', (message: unknown) => {
	if (events) run(events.channel, { message, index: events.sent++ })
})
