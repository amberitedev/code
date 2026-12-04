// A Core with a history, for trying every `copal` command: Friends SMP (Fabric, shared, four
// backups, two older than 30 days), Minigames (Paper) and Skyblock running, Creative stopped,
// Hardcore crashed out of memory, Build Contest never started, and Old World's game files and
// Java left unused by its deletion. Each event happened during setup and is then dated over the
// past seven weeks. Its data folder is `.data/cores/1`; run the commands with `CORE_DATA_DIR`.

import { core, type PowerAction, type ServerPower } from '@amberite/contracts/core'
import { instanceContent } from '@amberite/contracts/engine'
import {
	call,
	FixtureError,
	patch,
	type Server,
	server,
	sql,
	stack,
	until,
} from '@amberite/fixtures'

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
	await call(machine, core.ChangePower, { id: target.id }, { action, op: crypto.randomUUID() })
	await until(
		`"${target.name}" is ${then}`,
		async () => (await call(machine, core.GetServer, { id: target.id })).power_state === then,
		// A first start generates the world, and Paper patches its jar first.
		{ timeoutMs: 5 * 60_000, everyMs: 500 },
	)
}

/** Backs up `target`, which is stopped, and waits until the backup is made. */
async function backup(target: Server, name: string, daysAgo: number): Promise<void> {
	const { id } = await call(machine, core.CreateBackup, { id: target.id }, { name })
	await until(`"${name}" of "${target.name}" is made`, async () => {
		const made = (await call(machine, core.ListBackups, { id: target.id })).backups.find(
			(each) => each.id === id,
		)
		if (made?.status === 'error') throw new FixtureError(`"${name}" of "${target.name}" failed.`)
		return made?.status === 'done'
	})
	backups.push({ id, daysAgo })
}

await call(machine, core.AcceptEula)

// One at a time: installs that run together can race on the libraries they share. The two
// Fabric servers share the pack's mods, and every 1.21 server shares Java 21.
const pack = new URL('../packs/drop-check.mrpack', import.meta.url)
const smp = await server(machine, {
	name: 'Friends SMP',
	loader: 'Fabric',
	gameVersion: '1.21.1',
	pack,
})
const creative = await server(machine, {
	name: 'Creative',
	loader: 'Fabric',
	gameVersion: '1.21.1',
	pack,
})
const minigames = await server(machine, {
	name: 'Minigames',
	loader: 'Paper',
	gameVersion: '1.21.1',
})
const skyblock = await server(machine, { name: 'Skyblock', gameVersion: '1.21.4' })
const hardcore = await server(machine, { name: 'Hardcore', gameVersion: '1.21.1' })
await server(machine, { name: 'Build Contest', gameVersion: '1.21.4' })
// The only server on Java 17.
const oldWorld = await server(machine, { name: 'Old World', gameVersion: '1.20.1' })

// A pack names the server after itself.
for (const each of [smp, creative]) {
	await call(machine, core.ChangeServer, { id: each.id }, { name: each.name, update_channel: null })
}
await call(machine, core.SetMemory, { id: minigames.id }, { memory_mb: 1536 })
await call(machine, core.SetMemory, { id: skyblock.id }, { memory_mb: 1024 })
// A share cannot carry an uploaded pack, so it is unlinked first, as the App offers. The config
// goes out in a second version, whose home copy this Core keeps.
await call(machine, instanceContent.UnlinkModpack, { id: smp.id })
await call(
	machine,
	core.ShareServer,
	{ id: smp.id },
	{ file_paths: ['config/drop-check.txt'], removed_paths: [], restart: false },
)
await happened(47)

// Of stopped servers only: a world that is still being made can change under a backup.
await power(smp, 'Start', 'running')
await power(smp, 'Stop', 'stopped')
await backup(smp, 'Spawn finished', 45)
await happened(45)

await backup(smp, 'Before the nether', 38)
await happened(38)

await power(creative, 'Start', 'running')
await power(creative, 'Stop', 'stopped')
await backup(creative, 'Before the redstone rework', 20)
await happened(20)

await call(machine, core.DeleteServer, { id: oldWorld.id })
await happened(12)

await power(smp, 'Start', 'running')
await power(smp, 'Stop', 'stopped')
await backup(smp, 'End fight', 9)
await happened(9)

await power(minigames, 'Start', 'running')
await power(minigames, 'Stop', 'stopped')
await happened(6)

await power(skyblock, 'Start', 'running')
await power(skyblock, 'Stop', 'stopped')
await happened(4)

await backup(smp, 'Weekly', 2)
await happened(2)

// Far too little heap: Java ends at its first OutOfMemoryError. Crash restart is off by default,
// so it stays crashed.
await call(
	machine,
	core.SetFlags,
	{ id: hardcore.id },
	{ flags: ['-Xms16M', '-Xmx32M', '-XX:+ExitOnOutOfMemoryError'] },
)
await call(
	machine,
	core.ChangePower,
	{ id: hardcore.id },
	{ action: 'Start', op: crypto.randomUUID() },
)
// A background writer logs the crash after the run ends: wait for its row, so the checkpoint
// below dates it.
await until(
	'"Hardcore" crashes',
	async () => {
		const { data } = await call(machine, core.ListEventLog, null, undefined, {
			server_id: hardcore.id,
			problems_only: true,
		})
		return data.some((entry) => entry.action.action === 'server_crashed')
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
for (const each of [smp, minigames, skyblock]) await power(each, 'Start', 'running')
