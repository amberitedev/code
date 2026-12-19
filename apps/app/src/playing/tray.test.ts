import * as DateTime from 'effect/DateTime'
import { expect, test } from 'vite-plus/test'

import { playtime, trayKeys } from './tray.ts'

const at = (iso: string) => DateTime.makeUnsafe(iso)
const process = (id: string, startTime: string) => ({
	processId: id,
	instanceId: `local:${id}`,
	instancePath: id,
	instanceName: id,
	startTime: at(startTime),
})

test('the newest key leads until the user picks another, and a crash takes its place in time', () => {
	const older = process('older', '2026-01-01T10:00:00Z')
	const newer = process('newer', '2026-01-01T11:00:00Z')
	const crash = { instanceId: 'local:gone', instanceName: 'Gone', at: at('2026-01-01T10:30:00Z') }
	const ids = (chosen: string | null) =>
		trayKeys([older, newer], [crash], chosen).map((key) => key.id)

	expect(ids(null)).toEqual(['newer', 'crash:local:gone', 'older'])
	expect(ids('older')).toEqual(['older', 'newer', 'crash:local:gone'])
	expect(ids('stopped')).toEqual(['newer', 'crash:local:gone', 'older'])
})

test('playtime counts whole minutes since the start', () => {
	const start = Date.parse('2026-01-01T10:00:00Z')
	expect(playtime(start, Date.parse('2026-01-01T10:42:59Z'))).toEqual({ hours: 0, minutes: 42 })
	expect(playtime(start, Date.parse('2026-01-01T11:12:00Z'))).toEqual({ hours: 1, minutes: 12 })
})
