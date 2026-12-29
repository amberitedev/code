// A Core with a history, for trying every `core-cli` command: Friends SMP (Fabric, shared, four
// backups, two older than 30 days), Minigames and Skyblock running, Creative stopped, Hardcore
// crashed, Build Contest never started, and Old World deleted with its Java left unused. Events
// are dated over the past seven weeks. Its data folder is `.data/cores/1`: set `CORE_DATA_DIR`.

import type { Backup, PowerAction, ServerPower } from '@amberite/contracts/core'
import {
	engine,
	FixtureError,
	onCore,
	patch,
	type Server,
	server,
	sql,
	stack,
	until,
	watchServer,
} from '@amberite/fixtures'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'

const {
	cores: [machine],
} = await stack({ apps: ['alice'], cores: [{ owner: 'alice' }] })

/** Where each stretch of the Core's log ends, and how many days ago it happened. */
const stretches: Array<{ readonly last: number; readonly daysAgo: number }> = []
const backups: Array<{ readonly id: string; readonly daysAgo: number }> = []

/** Everything since the last call happened `daysAgo` days ago. */
async function happened(daysAgo: number): Promise<void> {
	const [row] = await sql(machine, 'SELECT max(id) AS last FROM activity')
	stretches.push({ last: Number(row?.last ?? 0), daysAgo })
}

/** Sends `action` to `target` and waits until it is `then`. */
async function power(target: Server, action: PowerAction, then: ServerPower): Promise<void> {
	await onCore(machine, (rpc) => rpc.SetPower({ serverId: target.id, action }))
	await watchServer(machine, target.id, (now) => now.power === then)
}

/** Backs up `target`, which is stopped, and waits until the backup is made. */
async function backup(target: Server, name: string, daysAgo: number): Promise<void> {
	const made = await onCore(machine, (rpc) =>
		Effect.gen(function* () {
			const { backupId } = yield* rpc.CreateBackup({ serverId: target.id, name })
			return yield* rpc.WatchBackups({ serverId: target.id }).pipe(
				Stream.map((queue) => queue.backups.find((each) => each.id === backupId)),
				Stream.filter(
					(backup): backup is Backup => backup?.status === 'done' || backup?.status === 'error',
				),
				Stream.runHead,
				Effect.flatMap(Effect.fromOption),
			)
		}),
	)
	if (made.status === 'error')
		throw new FixtureError({ message: `"${name}" of "${target.name}" failed.` })
	backups.push({ id: made.id, daysAgo })
}

await onCore(machine, (rpc) => rpc.AcceptEula())

// One at a time: installs that run together can race on the libraries they share. The two
// Fabric servers share the pack's mods, and every 1.21 server shares Java 21.
const pack = new URL('../packs/drop-check.mrpack', import.meta.url)
const smp = await server(machine, {
	name: 'Friends SMP',
	loader: 'fabric',
	gameVersion: '1.21.1',
	pack,
})
const creative = await server(machine, {
	name: 'Creative',
	loader: 'fabric',
	gameVersion: '1.21.1',
	pack,
})
const minigames = await server(machine, {
	name: 'Minigames',
	loader: 'paper',
	gameVersion: '1.21.1',
})
const skyblock = await server(machine, { name: 'Skyblock', gameVersion: '1.21.4' })
const hardcore = await server(machine, { name: 'Hardcore', gameVersion: '1.21.1' })
await server(machine, { name: 'Build Contest', gameVersion: '1.21.4' })
// The only server on Java 17.
const oldWorld = await server(machine, { name: 'Old World', gameVersion: '1.20.1' })

// A pack names the server after itself.
for (const each of [smp, creative]) {
	await onCore(machine, (rpc) =>
		rpc.EditServer({ serverId: each.id, name: each.name, updateChannel: null }),
	)
}
await onCore(machine, (rpc) => rpc.SetMemory({ serverId: minigames.id, memoryMb: 1536 }))
await onCore(machine, (rpc) => rpc.SetMemory({ serverId: skyblock.id, memoryMb: 1024 }))
// A share cannot carry an uploaded pack, so it is unlinked first, as the App offers. The config
// goes out in a second version, whose home copy this Core keeps.
await engine(machine, (rpc) => rpc.UnlinkModpack({ instanceId: smp.id }))
await onCore(machine, (rpc) =>
	rpc.ShareServer({
		serverId: smp.id,
		filePaths: ['config/drop-check.txt'],
		removedPaths: [],
		restart: false,
	}),
)
await happened(47)

// Of stopped servers only: a world that is still being made can change under a backup.
await power(smp, 'start', 'running')
await power(smp, 'stop', 'stopped')
await backup(smp, 'Spawn finished', 45)
await happened(45)

await backup(smp, 'Before the nether', 38)
await happened(38)

await power(creative, 'start', 'running')
await power(creative, 'stop', 'stopped')
await backup(creative, 'Before the redstone rework', 20)
await happened(20)

await onCore(machine, (rpc) => rpc.DeleteServer({ serverId: oldWorld.id }), { dangerous: true })
await happened(12)

await power(smp, 'start', 'running')
await power(smp, 'stop', 'stopped')
await backup(smp, 'End fight', 9)
await happened(9)

await power(minigames, 'start', 'running')
await power(minigames, 'stop', 'stopped')
await happened(6)

await power(skyblock, 'start', 'running')
await power(skyblock, 'stop', 'stopped')
await happened(4)

await backup(smp, 'Weekly', 2)
await happened(2)

// Far too little heap: Java ends at its first OutOfMemoryError. Crash restart is off by default,
// so it stays crashed.
await onCore(machine, (rpc) =>
	rpc.SetFlags({
		serverId: hardcore.id,
		flags: ['-Xms16M', '-Xmx32M', '-XX:+ExitOnOutOfMemoryError'],
	}),
)
await onCore(machine, (rpc) => rpc.SetPower({ serverId: hardcore.id, action: 'start' }))
// A background writer logs the crash after the run ends: wait for its row, so the checkpoint
// below dates it.
await until(
	'"Hardcore" crashes',
	async () => {
		const { entries } = await onCore(machine, (rpc) =>
			rpc.ListEventLog({
				serverId: hardcore.id,
				problemsOnly: true,
				from: null,
				to: null,
				limit: null,
				order: null,
				cursor: null,
				after: null,
			}),
		)
		return entries.some((entry) => entry.action._tag === 'ServerCrashed')
	},
	{ timeoutMs: 5 * 60_000, everyMs: 500 },
)
await happened(1)

// Each stretch a minute apart in the order it was recorded.
const now = Math.floor(Date.now() / 1000)
const at = (daysAgo: number) => now - daysAgo * 86_400
let after = 0
for (const { last, daysAgo } of stretches) {
	const rows = await sql(machine, 'SELECT id FROM activity WHERE id > ? AND id <= ? ORDER BY id', [
		after,
		last,
	])
	for (const [index, row] of rows.entries()) {
		await patch(machine, 'activity', { id: row.id }, { at: at(daysAgo) + index * 60 })
	}
	after = last
}
for (const { id, daysAgo } of backups) {
	await patch(machine, 'backups', { id }, { created_at: at(daysAgo) })
}

// After the patch: the next call restarts the Core first, so these start on the new one.
for (const each of [smp, minigames, skyblock]) await power(each, 'start', 'running')
