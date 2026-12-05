import type { ProcessMetadata, ProcessPayload } from '@amberite/contracts/engine'
import { expect, test } from 'vite-plus/test'

import { nextCrashes, playtime, trayKeys } from './instance-tray'

const process = (uuid: string, startTime: string): ProcessMetadata => ({
	uuid,
	instance_id: `local:${uuid}`,
	instance_path: uuid,
	instance_name: uuid,
	start_time: startTime,
})
const event = (
	instanceId: string,
	kind: ProcessPayload['event'],
	crashed = false,
): ProcessPayload => ({ instance_id: instanceId, uuid: 'u', event: kind, crashed, message: '' })

test('the newest key leads until the user picks another, and a crash takes its place in time', () => {
	const older = process('older', '2026-01-01T10:00:00Z')
	const newer = process('newer', '2026-01-01T11:00:00Z')
	const crash = { instanceId: 'local:gone', at: Date.parse('2026-01-01T10:30:00Z') }
	const ids = (chosen: string | null) =>
		trayKeys([older, newer], [crash], chosen).map((key) => key.id)

	expect(ids(null)).toEqual(['newer', 'crash:local:gone', 'older'])
	expect(ids('older')).toEqual(['older', 'newer', 'crash:local:gone'])
	expect(ids('stopped')).toEqual(['newer', 'crash:local:gone', 'older'])
})

test('a crash stays until its instance launches again, and a clean exit adds none', () => {
	let crashes = nextCrashes([], event('local:a', 'finished'), 1)
	expect(crashes).toEqual([])

	crashes = nextCrashes(crashes, event('local:a', 'finished', true), 2)
	crashes = nextCrashes(crashes, event('local:b', 'finished', true), 3)
	crashes = nextCrashes(crashes, event('local:a', 'finished', true), 4)
	expect(crashes).toEqual([
		{ instanceId: 'local:b', at: 3 },
		{ instanceId: 'local:a', at: 4 },
	])

	expect(nextCrashes(crashes, event('local:a', 'launched'), 5)).toEqual([
		{ instanceId: 'local:b', at: 3 },
	])
})

test('playtime counts whole minutes since the start', () => {
	const start = '2026-01-01T10:00:00Z'
	expect(playtime(start, Date.parse('2026-01-01T10:42:59Z'))).toEqual({ hours: 0, minutes: 42 })
	expect(playtime(start, Date.parse('2026-01-01T11:12:00Z'))).toEqual({ hours: 1, minutes: 12 })
})
