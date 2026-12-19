import * as DateTime from 'effect/DateTime'
import { describe, expect, it } from 'vitest'

import { liveLines, textLines } from './logLines.ts'

describe('liveLines', () => {
	it('prints a structured event as the log file does, its stack trace as errors', () => {
		const event = {
			_tag: 'Log4j' as const,
			timestampMillis: DateTime.toEpochMillis(
				DateTime.makeZonedUnsafe(
					{ year: 2026, month: 1, day: 1, hour: 9, minute: 5, second: 7 },
					{ timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
				),
			),
			loggerName: null,
			level: 'WARN',
			threadName: 'Render thread',
			message: 'Missing texture\nminecraft:block/stone',
			throwable: 'java.io.FileNotFoundException\n\tat Foo.bar(Foo.java:12)\n',
		}
		expect(liveLines(event)).toEqual([
			{ text: '[09:05:07] [Render thread/WARN]: Missing texture', level: 'warn' },
			{ text: 'minecraft:block/stone', level: 'warn' },
			{ text: 'java.io.FileNotFoundException', level: 'error' },
			{ text: '\tat Foo.bar(Foo.java:12)', level: 'error' },
		])
	})
})

describe('textLines', () => {
	it('keeps blank lines inside the log but not the final newline', () => {
		expect(textLines('[main/INFO]: a\n\n[main/ERROR]: b\n').map((line) => line.text)).toEqual([
			'[main/INFO]: a',
			'',
			'[main/ERROR]: b',
		])
	})
})
