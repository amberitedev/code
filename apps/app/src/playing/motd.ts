import type { Html } from 'effect/ui/html'
import * as Predicate from 'effect/Predicate'

const COLORS: Readonly<Record<string, string>> = {
	black: '#000000',
	dark_blue: '#0000aa',
	dark_green: '#00aa00',
	dark_aqua: '#00aaaa',
	dark_red: '#aa0000',
	dark_purple: '#aa00aa',
	gold: '#ffaa00',
	gray: '#aaaaaa',
	dark_gray: '#555555',
	blue: '#5555ff',
	green: '#55ff55',
	aqua: '#55ffff',
	red: '#ff5555',
	light_purple: '#ff55ff',
	yellow: '#ffff55',
	white: '#ffffff',
}
/** The colors in the order of their `§0` to `§f` codes. */
const CODES = Object.values(COLORS)

interface Look {
	readonly color?: string
	readonly bold?: boolean
	readonly italic?: boolean
	readonly underlined?: boolean
	readonly strikethrough?: boolean
}

export interface MotdRun extends Look {
	readonly text: string
}

const LOOKS: Readonly<Record<string, Look>> = {
	l: { bold: true },
	m: { strikethrough: true },
	n: { underlined: true },
	o: { italic: true },
}

/** Splits text at its `§` codes. A color or `§r` starts over from what the text inherits. */
const fromCodes = (text: string, inherited: Look): ReadonlyArray<MotdRun> => {
	const [first = '', ...rest] = text.split('§')
	let look = inherited
	return [
		{ ...inherited, text: first },
		...rest.map((part) => {
			const code = part.charAt(0).toLowerCase()
			const color = /^[0-9a-f]$/.test(code) ? CODES[Number.parseInt(code, 16)] : undefined
			look =
				color !== undefined ? { color } : code === 'r' ? inherited : { ...look, ...LOOKS[code] }
			return { ...look, text: part.slice(1) }
		}),
	].filter((run) => run.text !== '')
}

const LOOK_KEYS = ['bold', 'italic', 'underlined', 'strikethrough'] as const

/** A server's message of the day, text or a chat component, as runs of text that look the same. */
export const motdRuns = (motd: unknown, inherited: Look = {}): ReadonlyArray<MotdRun> => {
	if (typeof motd === 'string') return fromCodes(motd, inherited)
	if (Array.isArray(motd)) return motd.flatMap((part) => motdRuns(part, inherited))
	if (!Predicate.isObject(motd)) return []
	const fields: Readonly<Record<string, unknown>> = { ...motd }
	const look = { ...inherited }
	for (const key of LOOK_KEYS) {
		const value = fields[key]
		if (typeof value === 'boolean') Object.assign(look, { [key]: value })
	}
	const { color } = fields
	if (typeof color === 'string') {
		const known = /^#[0-9a-f]{6}$/i.test(color) ? color : COLORS[color]
		if (known !== undefined) Object.assign(look, { color: known })
	}
	return [...motdRuns(fields['text'], look), ...motdRuns(fields['extra'], look)]
}

/** A server's message of the day in Minecraft's font and colors, on two lines at most. */
export const Motd = <M>(h: Html.H<M>, runs: ReadonlyArray<MotdRun>) =>
	h.div
		.class('line-clamp-2 whitespace-pre-line font-minecraft font-normal leading-5 text-secondary')
		.children(
			runs.map((run) =>
				h.span
					.class(
						run.bold === true && 'font-bold',
						run.italic === true && 'italic',
						run.underlined === true && 'underline',
						run.strikethrough === true && 'line-through',
					)
					.style(run.color === undefined ? {} : { color: run.color })
					.children(run.text),
			),
		)
