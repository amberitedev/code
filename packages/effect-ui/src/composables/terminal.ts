import type { FitAddon } from '@xterm/addon-fit'
import type { SearchAddon } from '@xterm/addon-search'
import type { ITerminalOptions, Terminal } from '@xterm/xterm'
import { Effect, Queue, Schema, Stream } from 'effect'
import { Mount, UiSchema } from 'effect/ui'

export function getCssVar(name: string, fallback: string): string {
	if (typeof document === 'undefined') return fallback
	const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
	return value || fallback
}

function buildTerminalTheme() {
	const surface2 = getCssVar('--surface-2', '#1d1f23')
	const surface5 = getCssVar('--surface-5', '#42444a')
	const textDefault = getCssVar('--color-text-default', '#b0bac5')
	const textTertiary = getCssVar('--color-text-tertiary', '#96a2b0')
	const textPrimary = getCssVar('--color-text-primary', '#ffffff')
	const red = getCssVar('--color-red', '#ff496e')
	const orange = getCssVar('--color-orange', '#ffa347')
	const green = getCssVar('--color-green', '#ff641a')
	const blue = getCssVar('--color-blue', '#4a9eff')
	const purple = getCssVar('--color-purple', '#bc3fbc')

	return {
		background: surface2,
		foreground: textDefault,
		cursor: textDefault,
		cursorAccent: surface2,
		selectionBackground: 'rgba(128, 128, 128, 0.3)',
		black: surface2,
		red,
		green,
		yellow: orange,
		blue,
		magenta: purple,
		cyan: textTertiary,
		white: textDefault,
		brightBlack: surface5,
		brightRed: red,
		brightGreen: green,
		brightYellow: orange,
		brightBlue: blue,
		brightMagenta: purple,
		brightCyan: textTertiary,
		brightWhite: textPrimary,
		scrollbarSliderBackground: surface5,
		scrollbarSliderHoverBackground: surface5,
		scrollbarSliderActiveBackground: surface5,
		overviewRulerBorder: 'transparent',
	}
}

/** The terminal a `TerminalMount` opened, what `useTerminal` returned. */
export interface TerminalHandle {
	readonly terminal: Terminal
	readonly fitAddon: FitAddon
	readonly searchAddon: SearchAddon
	readonly write: (data: string) => void
	/** Writes a line, starting a new one unless nothing was written since the last clear. */
	readonly writeln: (data: string) => void
	readonly clear: () => void
	readonly reset: () => void
	readonly fit: () => void
	readonly scrollToBottom: () => void
}

/** What a `TerminalMount` reports. */
export const TerminalEvent = UiSchema.TaggedEnum({
	Ready: {},
	Resized: {},
	/** Whether the view follows the output: false once scrolled up more than two rows. */
	ChangedAtBottom: { atBottom: Schema.Boolean },
})
export type TerminalEvent = typeof TerminalEvent.Type

/**
 * `useTerminal`: opens an xterm.js terminal in the element, fitted to it and themed from the
 * App's CSS variables, read-only, following its output while scrolled to the bottom.
 *
 * `attach` runs once the terminal is open, for as long as the element lives: it writes the
 * output, such as a console's lines from a Stream. Changing `scrollToBottom` (a counter) scrolls
 * to the end, as the old `scrollToBottom()`. `options` and `attach` compare by identity, so pass
 * module-level values.
 *
 * ```ts
 * h.div.onMount(TerminalMount({ attach: writeConsole, scrollToBottom: model.bottomRequests })
 *   .pipe(Mount.map((event) => Msg.Terminal({ event }))))
 * ```
 */
export const TerminalMount = Mount.makeStream(
	'Terminal',
	{
		args: {
			scrollback: Schema.optional(Schema.Number),
			options: Schema.optional(
				Schema.declare((input): input is ITerminalOptions => typeof input === 'object'),
			),
			attach: Schema.optional(
				Schema.declare(
					(input): input is (handle: TerminalHandle) => Effect.Effect<void> =>
						typeof input === 'function',
				),
			),
			scrollToBottom: Schema.optional(Schema.Number),
		},
	},
	(container: HTMLElement, args, changes) =>
		Stream.callback<TerminalEvent>((queue) =>
			Effect.gen(function* () {
				const [{ Terminal }, { FitAddon }, { SearchAddon }] = yield* Effect.promise(() =>
					Promise.all([
						import('@xterm/xterm'),
						import('@xterm/addon-fit'),
						import('@xterm/addon-search'),
						import('@xterm/xterm/css/xterm.css'),
					]),
				)
				const fit = new FitAddon()
				const search = new SearchAddon()
				const term = yield* Effect.acquireRelease(
					Effect.sync(() => {
						const term = new Terminal({
							disableStdin: true,
							scrollback: args.scrollback ?? Infinity,
							convertEol: true,
							smoothScrollDuration: 125,
							fontFamily: 'monospace',
							fontSize: 14,
							lineHeight: 1.5,
							allowProposedApi: true,
							theme: buildTerminalTheme(),
							...args.options,
						})
						term.loadAddon(fit)
						term.loadAddon(search)
						term.open(container)
						return term
					}),
					(term) => Effect.sync(() => term.dispose()),
				)
				// Vue's `nextTick` before the first fit.
				yield* Effect.promise(() => Promise.resolve())
				const fitToContainer = () => {
					const dims = fit.proposeDimensions()
					if (dims) term.resize(dims.cols, dims.rows)
				}
				fitToContainer()

				term.options.disableStdin = true
				term.write('\x1b[?25l')

				term.attachCustomKeyEventHandler((e) => {
					if (e.type !== 'keydown') return true
					const mod = e.ctrlKey || e.metaKey
					if (!mod) return true
					const key = e.key.toLowerCase()
					if (key === 'a') {
						e.preventDefault()
						term.selectAll()
						return false
					}
					if (key === 'c' || key === 'insert') {
						return false
					}
					return true
				})

				let atBottom = true
				const setAtBottom = (next: boolean) => {
					if (next === atBottom) return
					atBottom = next
					Queue.offerUnsafe(queue, TerminalEvent.ChangedAtBottom({ atBottom }))
				}
				term.onScroll(() => {
					const buffer = term.buffer.active
					setAtBottom(buffer.baseY - buffer.viewportY <= 2)
				})
				term.onWriteParsed(() => {
					if (atBottom) term.scrollToBottom()
				})

				let hasWritten = false
				const scrollToBottom = () => {
					term.scrollToBottom()
					setAtBottom(true)
					// scrollToBottom is unreliable, so it is repeated until it sticks.
					let calls = 0
					const interval = setInterval(() => {
						term.scrollToBottom()
						if (++calls >= 10) clearInterval(interval)
					}, 25)
				}
				const handle: TerminalHandle = {
					terminal: term,
					fitAddon: fit,
					searchAddon: search,
					write: (data) => {
						term.write(data)
						hasWritten = true
					},
					writeln: (data) => {
						term.write(hasWritten ? '\r\n' + data : data)
						hasWritten = true
					},
					clear: () => {
						term.clear()
						hasWritten = false
					},
					reset: () => {
						term.reset()
						hasWritten = false
					},
					fit: fitToContainer,
					scrollToBottom,
				}

				const preventWheel = (e: WheelEvent) => e.preventDefault()
				yield* Effect.acquireRelease(
					Effect.sync(() => {
						container.addEventListener('wheel', preventWheel, { passive: false })
						const resizes = new ResizeObserver(() => {
							fitToContainer()
							Queue.offerUnsafe(queue, TerminalEvent.Resized())
						})
						resizes.observe(container)
						const themes = new MutationObserver(() => {
							term.options.theme = buildTerminalTheme()
						})
						themes.observe(document.documentElement, {
							attributes: true,
							attributeFilter: ['data-theme', 'class'],
						})
						return { resizes, themes }
					}),
					({ resizes, themes }) =>
						Effect.sync(() => {
							container.removeEventListener('wheel', preventWheel)
							resizes.disconnect()
							themes.disconnect()
						}),
				)

				Queue.offerUnsafe(queue, TerminalEvent.Ready())
				if (args.attach) yield* Effect.forkScoped(args.attach(handle))
				let bottomRequests = args.scrollToBottom
				yield* Stream.runForEach(changes, (next) =>
					Effect.sync(() => {
						if (next.scrollToBottom !== bottomRequests) scrollToBottom()
						bottomRequests = next.scrollToBottom
					}),
				).pipe(Effect.forkScoped)
			}),
		),
)
