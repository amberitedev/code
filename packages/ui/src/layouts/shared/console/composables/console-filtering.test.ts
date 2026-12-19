import type { IDecoration, Terminal } from '@xterm/xterm'
import { describe, expect, it } from 'vite-plus/test'

import {
	applySearchHighlights,
	buildConsoleFilterPredicate,
	clearSearchHighlights,
	colorize,
	getHighlightVersion,
	highlightAppendedRange,
	initialConsoleFilters,
	rewriteTerminal,
	toggleConsoleFilter,
} from './console-filtering.ts'

interface RecordedDecoration {
	line: number
	x: number
	width: number
	disposed: boolean
}

function makeMockTerminal(lines: Array<{ text: string; isWrapped?: boolean }>, cols = 20) {
	const decorations: RecordedDecoration[] = []
	const writes: string[] = []
	let resetCount = 0

	const terminal = {
		cols,
		buffer: {
			active: {
				baseY: 0,
				cursorY: Math.max(0, lines.length - 1),
				get length() {
					return lines.length
				},
				getLine(y: number) {
					const line = lines[y]
					if (!line) return undefined
					return {
						isWrapped: Boolean(line.isWrapped),
						translateToString: () => line.text,
					}
				},
			},
		},
		registerMarker(offset: number) {
			const line = Math.max(0, lines.length - 1) + offset
			return { line, isDisposed: false, dispose: () => {} }
		},
		registerDecoration(opts: { marker: { line: number }; x: number; width: number }) {
			const record: RecordedDecoration = {
				line: opts.marker.line,
				x: opts.x,
				width: opts.width,
				disposed: false,
			}
			decorations.push(record)
			return {
				marker: opts.marker,
				dispose: () => {
					record.disposed = true
				},
			} as unknown as IDecoration
		},
		reset() {
			resetCount++
		},
		write(data: string, cb?: () => void) {
			writes.push(data)
			cb?.()
		},
	} as unknown as Terminal

	return { terminal, decorations, writes, getResetCount: () => resetCount }
}

describe('console-filtering', () => {
	it('toggles filter levels and builds matching predicates', () => {
		expect(buildConsoleFilterPredicate(initialConsoleFilters)).toBeNull()

		const onlyError = toggleConsoleFilter(initialConsoleFilters, 'error')
		expect(onlyError).toEqual(['error'])
		const predicate = buildConsoleFilterPredicate(onlyError)!
		expect(predicate({ text: 'err', level: 'error' })).toBe(true)
		expect(predicate({ text: 'plain', level: null })).toBe(false)

		const infoAndError = toggleConsoleFilter(onlyError, 'info')
		expect(buildConsoleFilterPredicate(infoAndError)!({ text: 'plain', level: null })).toBe(true)

		// Removing the last specific level falls back to 'all'.
		expect(toggleConsoleFilter(onlyError, 'error')).toEqual(['all'])
		expect(toggleConsoleFilter(infoAndError, 'all')).toEqual(['all'])
	})

	it('colorizes lines by log level', () => {
		expect(colorize({ text: 'boom', level: 'error' })).toBe('\x1b[31;40mboom\x1b[K\x1b[0m')
		expect(colorize({ text: 'careful', level: 'warn' })).toBe('\x1b[33;40mcareful\x1b[K\x1b[0m')
		expect(colorize({ text: 'detail', level: 'debug' })).toBe('\x1b[90mdetail\x1b[0m')
		expect(colorize({ text: 'plain', level: 'info' })).toBe('plain')
	})

	it('highlights wrapped search matches and updates appended rows without losing earlier decorations', () => {
		const lines: Array<{ text: string; isWrapped?: boolean }> = [
			{ text: 'hello world' },
			{ text: 'wrapped foo' },
			{ text: 'bar line', isWrapped: true },
		]
		const { terminal, decorations } = makeMockTerminal(lines, 11)

		const version = applySearchHighlights(terminal, 'foobar')
		expect(getHighlightVersion(terminal)).toBe(version)
		// "foobar" starts at col 8 on row 1 (width 3) and wraps to col 0 on row 2 (width 3).
		expect(decorations.filter((d) => !d.disposed)).toEqual([
			{ line: 1, x: 8, width: 3, disposed: false },
			{ line: 2, x: 0, width: 3, disposed: false },
		])

		lines.push({ text: 'more foobar' })
		highlightAppendedRange(terminal, 3, version)
		expect(decorations.filter((d) => !d.disposed)).toHaveLength(3)

		// Stale version is ignored.
		lines.push({ text: 'foobar' })
		highlightAppendedRange(terminal, 4, version - 1)
		expect(decorations.filter((d) => !d.disposed)).toHaveLength(3)

		clearSearchHighlights(terminal)
		expect(decorations.every((d) => d.disposed)).toBe(true)
	})

	it('rewrites terminal with synchronized output escape codes and reapplies highlights', () => {
		const { terminal, writes, getResetCount } = makeMockTerminal([{ text: 'a' }])
		let called = false

		rewriteTerminal(
			terminal,
			[
				{ text: 'info line', level: 'info' },
				{ text: 'err line', level: 'error' },
			],
			buildConsoleFilterPredicate(['error']),
			'err',
			() => {
				called = true
			},
		)

		expect(getResetCount()).toBe(1)
		expect(writes).toEqual([
			'\x1b[?25l',
			'\x1b[?2026h',
			'\x1b[31;40merr line\x1b[K\x1b[0m',
			'\x1b[?2026l',
		])
		expect(called).toBe(true)
	})
})
