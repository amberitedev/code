import type { Log, LiveLog } from '@amberite/contracts/engine'
import * as DateTime from 'effect/DateTime'
import { detectLogLevel } from '@amberite/effect-ui/layouts/shared/console/composables/log-level'
import type { LogLevel, LogLine } from '@amberite/effect-ui/layouts/shared/console/types'

/** Old logs worth showing: the game's own, never empty, not the launcher's. */
export const isShownLog = (log: Log) =>
	log.filename !== 'latest_stdout.log' &&
	log.filename !== 'latest_stdout' &&
	log.filename !== 'launcher_log.txt' &&
	log.output !== '' &&
	(log.filename.includes('.log') || log.filename.endsWith('.txt'))

/** A saved log's text as lines, each with the level its text names. */
export const textLines = (output: string): Array<LogLine> =>
	output
		.split(/\r?\n/)
		.filter((text, index, lines) => text !== '' || index < lines.length - 1)
		.map((text) => ({ text, level: detectLogLevel(text) }))

const log4jLevel = (level: string | null): LogLevel | null => {
	switch (level?.toUpperCase()) {
		case 'FATAL':
		case 'ERROR':
			return 'error'
		case 'WARN':
			return 'warn'
		case 'INFO':
			return 'info'
		case 'DEBUG':
			return 'debug'
		case 'TRACE':
			return 'trace'
		default:
			return null
	}
}

const clock = (millis: number) => {
	const { hour, minute, second } = DateTime.toParts(
		DateTime.makeZonedUnsafe(millis, { timeZone: DateTime.zoneMakeLocal() }),
	)
	return `[${[hour, minute, second].map((part) => String(part).padStart(2, '0')).join(':')}]`
}

/** The lines a live log event adds: a structured event as the game's own log file prints it. */
export const liveLines = (
	event: Exclude<LiveLog, { readonly _tag: 'Buffered' }>,
): Array<LogLine> => {
	if (event._tag === 'Legacy') return textLines(event.message)
	const level = log4jLevel(event.level)
	const time = event.timestampMillis === null ? '' : `${clock(event.timestampMillis)} `
	const [first = '', ...rest] = (event.message?.trim() ?? '').split(/[\r\n]+/)
	return [
		{ text: `${time}[${event.threadName ?? ''}/${event.level ?? ''}]: ${first}`, level },
		...rest.filter((text) => text !== '').map((text) => ({ text, level })),
		...(event.throwable ?? '')
			.split(/[\r\n]+/)
			.filter((text) => text !== '')
			.map((text): LogLine => ({ text, level: 'error' })),
	]
}
