import * as DateTime from 'effect/DateTime'
import { expect, test } from 'vite-plus/test'

import { latestStart, leadKey, playtime, trayKeys } from './tray.ts'

const at = (iso: string) => DateTime.makeUnsafe(iso)
const process = (id: string, startTime: string) => ({
	processId: id,
	instanceId: `local:${id}`,
	instancePath: id,
	instanceName: id,
	startTime: at(startTime),
	stop: 'ask' as const,
})

test('the newest game or crash leads until the user picks another', () => {
	const older = process('older', '2026-01-01T10:00:00Z')
	const newer = process('newer', '2026-01-01T11:00:00Z')
	const crash = { instanceId: 'local:gone', instanceName: 'Gone', at: at('2026-01-01T10:30:00Z') }
	const keys = trayKeys([older, newer], [crash])

	expect(keys.map(({ id }) => id)).toEqual(['newer', 'crash:local:gone', 'older'])
	const lead = (chosen: string) => leadKey(keys, { id: chosen, latestStart: latestStart(keys) })?.id
	expect(leadKey(keys, null)?.id).toBe('newer')
	expect(lead('older')).toBe('older')
	expect(lead('stopped')).toBe('newer')
})

test('a game that starts takes the place of the one the user picked', () => {
	const older = process('older', '2026-01-01T10:00:00Z')
	const newer = process('newer', '2026-01-01T11:00:00Z')
	const chosen = { id: 'older', latestStart: latestStart(trayKeys([older], [])) }

	expect(leadKey(trayKeys([older, newer], []), chosen)?.id).toBe('newer')
})

test('playtime is whole hours and minutes, and never below zero', () => {
	expect(playtime(0, 65 * 60_000 + 59_000)).toEqual({ hours: 1, minutes: 5 })
	expect(playtime(5000, 0)).toEqual({ hours: 0, minutes: 0 })
})
