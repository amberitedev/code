// Sets the Core up as a service with its own accounts, and runs a real Minecraft server on it.
// Usage: node proof.mjs <core binary>
import { createHash } from "node:crypto"
import { execFile, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const windows = process.platform === 'win32'
const mac = process.platform === 'darwin'
const core = path.resolve(process.argv[2])
const root = windows ? 'C:\\ProgramData\\amberite-core' : mac ? '/Library/Application Support/amberite-core' : '/var/lib/amberite-core'
const minecraft = process.env.PROOF_MC ?? '1.21.1'
const level = process.env.PROOF_LEVEL ?? 'minecraft:flat'
const noPlayers = minecraft.startsWith('1.7')
/** Copal Run cannot stop its saving, so a hot backup says to stop it first. */
let failed = 0
const check = (what, ok, detail = '') => {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail === '' ? '' : `  (${detail})`}`)
	if (!ok) failed++
}
const section = (name) => console.log(`\n== ${name}`)
/** One part of the proof. What fails in it is counted, and the next part still runs. */
const part = async (name, run) => {
	section(name)
	try {
		await run()
	} catch (error) {
		check(name, false, String(error))
	}
}
const sh = (program, args, options = {}) => {
	const done = spawnSync(program, args, { encoding: 'utf8', ...options })
	return { code: done.status, out: `${done.stdout ?? ''}${done.stderr ?? ''}`.trim() }
}
const admin = (program, args, options) =>
	windows ? sh(program, args, options) : sh('sudo', ['-E', program, ...args], options)
const ps = (script) => sh('powershell', ['-NoProfile', '-Command', script])

const dataDir = process.env.PROOF_DATA ?? root
let socketPath
const open = (tag, payload, onLine) =>
	new Promise((resolve, reject) => {
		const body = `${JSON.stringify({ _tag: 'Request', id: '1', tag, payload, headers: [] })}\n`
		const request = http.request(
			{
				socketPath,
				path: '/rpc',
				method: 'POST',
				headers: { host: 'amberite-core', 'content-type': 'application/ndjson', 'content-length': Buffer.byteLength(body) },
			},
			(response) => {
				let rest = ''
				response.setEncoding('utf8')
				response.on('data', (chunk) => {
					rest += chunk
					const lines = rest.split('\n')
					rest = lines.pop()
					for (const line of lines) if (line.trim()) onLine(JSON.parse(line), request)
				})
				response.on('end', () => (rest.trim() && onLine(JSON.parse(rest), request), resolve(response.statusCode)))
				response.on('error', reject)
			},
		)
		request.on('error', reject)
		request.end(body)
	})
class Refused extends Error {}
const call = async (tag, payload = null) => {
	let exit
	const status = await open(tag, payload, (line) => {
		if (line._tag === 'Exit') exit = line.exit
		else if (line._tag === 'Defect') exit = { _tag: 'Failure', cause: line }
	})
	if (!exit) throw new Refused(`${tag}: HTTP ${status}, no answer`)
	if (exit._tag !== 'Success') throw new Refused(`${tag}: ${JSON.stringify(exit.cause)}`)
	return exit.value
}
/** Collects a stream's items until `stop()`. */
const watch = (tag, payload) => {
	const items = []
	let live
	open(tag, payload, (line, request) => {
		live = request
		if (line._tag === 'Chunk') items.push(...line.values)
	}).catch(() => {}).finally(() => (state.ended = true))
	const state = { items, ended: false, stop: () => live?.destroy() }
	return state
}
const first = async (tag, payload) => {
	const stream = watch(tag, payload)
	await until(`the first of ${tag}`, () => stream.items.length > 0, 20)
	stream.stop()
	return stream.items[0]
}
const logs = () => {
	console.log('core status:', sh(core, ['status']))
	if (!windows) console.log(sh("sudo", ["journalctl", "-u", "amberite-core", "--no-pager", "-n", "60"]).out)
	const dir = path.join(dataDir, "logs")
	const names = windows ? (fs.existsSync(dir) ? fs.readdirSync(dir) : []) : sh("sudo", ["ls", dir]).out.split("\n")
	for (const name of names) console.log(name, "\n", (windows ? fs.readFileSync(path.join(dir, name), "utf8") : sh("sudo", ["cat", path.join(dir, name)]).out).slice(-4000))
}
const until = async (what, done, seconds = 60) => {
	let last
	const end = Date.now() + seconds * 1000
	for (;;) {
		try {
			const value = await done()
			if (value) return value
		} catch (error) {
			if (!(error instanceof Refused) && error.code === undefined) throw error
			last = error
		}
		if (Date.now() > end) {
			logs()
			throw new Error(`waited ${seconds} s for ${what}: ${last}`)
		}
		await sleep(250)
	}
}

section('setup')
const setup = admin(core, ['setup', '--no-modify-path'])
console.log(setup.out)
check('core setup', setup.code === 0)
const runs = path.join(dataDir, 'runs')
socketPath = windows
	? `\\\\.\\pipe\\amberite-core-${createHash("sha256").update(dataDir.toLowerCase()).digest("hex").slice(0, 12)}`
	: path.join(dataDir, "core.sock")
console.log("socket", socketPath)
await until('the Core', () => call('CheckHealth'), 60)

section('make a server')
await call('AcceptEula')
const { serverId } = await call('CreateServer', { name: 'Proof' })
await call('InstallLoader', { serverId, loader: 'vanilla', loaderVersion: null, gameVersion: minecraft })
const properties = await call('GetProperties', { serverId })
const known = Object.fromEntries(Object.keys(properties.known ?? {}).map((key) => [key, undefined]))
await call('SetProperties', { serverId, known: { ...known, ...(level && { levelType: level }), viewDistance: '3', simulationDistance: '3', maxTickTime: '-1' }, custom: {} })
await call('SetMemory', { serverId, memoryMb: 1536 })
const server = async () => (await first('WatchServers', null)).find((server) => server.serverId === serverId)
const power = async () => (await server()).power
const insight = () => call('GetInsight', { serverId })
const setPower = (action) => call('SetPower', { serverId, action })

const processes = () => {
	const out = windows
		? ps("Get-CimInstance Win32_Process -Filter \"Name like 'java%'\" | ForEach-Object { $o = Invoke-CimMethod -InputObject $_ -MethodName GetOwner; \"$($_.ProcessId) $($o.User)\" }").out
		: sh('ps', ['-eo', 'pid=,user:32=,args=']).out.split('\n').filter((line) => /bin\/java |\/java -/.test(line) && !/sudo|run-as-servers/.test(line)).map((line) => line.trim().split(/\s+/).slice(0, 2).join(' ')).join('\n')
	return out.split(/\r?\n/).filter(Boolean).map((line) => ({ pid: Number(line.split(' ')[0]), user: line.split(' ')[1] }))
}
const service = (action) =>
	windows ? ps(`${action === 'stop' ? 'Stop' : 'Start'}-Service amberite-core`) : sh('sudo', ['systemctl', action, 'amberite-core'])
const killOutside = (pid) => (windows ? sh('taskkill', ['/F', '/PID', String(pid)]) : sh('sudo', ['kill', '-KILL', String(pid)]))
const crashReport = () => {
	const dir = path.join(dataDir, 'servers', serverId, 'crash-reports')
	const names = windows ? (fs.existsSync(dir) ? fs.readdirSync(dir) : []) : sh('sudo', ['ls', dir]).out.split('\n')
	const newest = path.join(dir, names.sort().at(-1) ?? '')
	console.log(newest, '\n', (windows ? fs.readFileSync(newest, 'utf8') : sh('sudo', ['cat', newest]).out).slice(0, 5000))
}
const ready = async () => {
	const from = Date.now()
	await until('the world to load', async () => {
		if (['crashed', 'stopped'].includes(await power())) {
			crashReport()
			throw new Error('it crashed')
		}
		if (!noPlayers) return (await insight()).playersChecked
		await call('SendCommand', { serverId, command: 'list' })
		return true
	}, 120)
	console.log(`ready in ${Date.now() - from} ms`)
}

section('start')
{
	const states = watch('WatchServers', null)
	await until('the servers', () => states.items.length > 0, 20)
	const out = await new Promise((resolve) => execFile(core, ['start', 'Proof'], { encoding: 'utf8' }, (_, stdout, stderr) => resolve(stdout + stderr)))
	const seen = watch('WatchConsole', { serverId })
	await until('console lines', () => seen.items.length > 5, 20)
	seen.stop()
	states.stop()
	console.log(out)
	check('core-cli says where to join once players can', /Join at|Players join on/.test(out) && seen.items.some((line) => line.text.includes('Done (')))
	check('it was starting until then', states.items.some((all) => all[0].power === 'starting'))
}
await ready()
check('it runs', (await until('it to run', async () => (await power()) === 'running', 5)) === true)
const [java] = processes()
check('Java runs as amberite-servers', java?.user === 'amberite-servers', JSON.stringify(processes()))
const run = path.join(runs, serverId, 'minecraft')
if (windows) console.log(sh('icacls', [run]).out, '\n', sh('icacls', [path.join(run, 'output.log')]).out, '\n', sh('icacls', [path.join(run, 'agent.properties')]).out)
else {
	console.log(sh('sudo', ['ls', '-ld', runs, path.join(runs, serverId), run]).out)
	console.log(sh('sudo', ['ls', '-la', run]).out)
	const asServers = (script) => sh('sudo', ['-u', 'amberite-servers', 'sh', '-c', script])
	check('amberite-servers cannot change what the Core trusts', asServers(`cd '${run}' && { echo x > process || rm -f process || mv process p || rm -f lock || echo x > agent.properties; }`).code !== 0)
	check('amberite-servers cannot reach the staging folder or its settings', asServers(`touch '${path.join(runs, serverId)}/x'`).code !== 0)
}

let console_, said
await part('console', async () => {
	console_ = watch('WatchConsole', { serverId })
	await until('console lines', () => console_.items.some((line) => line.text.includes('Done (')), 20)
	said = async (command, text) => {
		const from = console_.items.length
		await call('SendCommand', { serverId, command })
		await until(`"${text}" in the console`, () => console_.items.slice(from).some((line) => line.text.includes(text)), 15)
		await sleep(700)
		return console_.items.slice(from).map((line) => line.text)
	}
	for (const [command, text] of [['list', 'players online'], ['time set 1000', 'Set the time to 1000'], ['say hello', 'hello'], ['nonsense', 'Unknown'], ['help', 'help']]) {
		const lines = await said(command, text)
		console.log(`> ${command}\n${lines.map((line) => `    ${line.slice(0, 300)}`).join('\n')}`)
		check(`"${command}" answers once`, lines.filter((line) => line.includes(text)).length === (command === 'help' ? lines.filter((line) => line.includes(text)).length : 1))
	}
})

/** Runs a console command, and what it printed until nothing came for a second. */
const answer = async (command) => {
	if (console_.ended) throw new Error('this view of the console ended')
	const from = console_.items.length
	await call('SendCommand', { serverId, command })
	await sleep(1200)
	return console_.items.slice(from).map((line) => line.text).join('\n')
}
const lists = () => first('WatchPlayerLists', { serverId })
const timed = async (what, tag, payload) => {
	const from = Date.now()
	await call(tag, { serverId, ...payload })
	console.log(`${what}: ${Date.now() - from} ms`)
}

await part('who may join, while it runs', async () => {
	const setting = async (key) => (windows ? fs.readFileSync(path.join(dataDir, 'servers', serverId, 'server.properties'), 'utf8') : sh('sudo', ['cat', path.join(dataDir, 'servers', serverId, 'server.properties')]).out).match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1].trim()
	await timed('allow', 'AllowPlayer', { name: 'jeb_', id: null })
	check('the game knows who is allowed', /jeb_/i.test(await answer('whitelist list')))
	const jeb = (await lists()).allowed.find((one) => one.name.toLowerCase() === 'jeb_')
	await timed('make an operator', 'SetOperator', { id: jeb.id, on: true })
	check('an operator', (await lists()).allowed.some((one) => one.id === jeb.id && one.operator))
	await timed('no operator any more', 'SetOperator', { id: jeb.id, on: false })
	check('no operator', (await lists()).allowed.some((one) => one.id === jeb.id && !one.operator))

	const distance = await setting('view-distance')
	await call('SetProperties', { serverId, known: { ...known, viewDistance: '5' }, custom: {} })
	await timed('whitelist off', 'SetWhitelist', { on: false })
	check('off, and the settings saved since the start stay', (await setting('white-list')) === 'false' && (await setting('view-distance')) === '5', `${distance} -> ${await setting('view-distance')}`)
	await timed('off again', 'SetWhitelist', { on: false })
	await timed('whitelist on', 'SetWhitelist', { on: true })
	const on = await answer('whitelist on')
	check('on, in the game too', (await setting('white-list')) === 'true' && (minecraft.startsWith('1.21') ? /already/i.test(on) : true), on)

	await timed('ban', 'BanPlayer', { name: 'Dinnerbone', id: null, reason: 'a reason' })
	const bans = await answer('banlist players')
	check('banned in the game', /dinnerbone/i.test(bans), bans)
	const banned = (await lists()).banned
	check('banned with its reason', banned.length === 1 && banned[0].reason === 'a reason', JSON.stringify(banned))
	await timed('unban', 'UnbanPlayer', { id: banned[0].id })
	check('no longer banned', (await lists()).banned.length === 0 && !/dinnerbone/i.test(await answer('banlist players')))
	await timed('disallow', 'DisallowPlayer', { id: jeb.id })
	check('no longer allowed', !/jeb_/i.test(await answer('whitelist list')) && (await lists()).allowed.length === 0)
})

await part('a ban the game does too late', async () => {
	if (windows || noPlayers) return
	const { pid } = processes()[0]
	sh('sudo', ['kill', '-STOP', String(pid)])
	// It counts as frozen after 180 s, so that happens while the Core waits for the ban.
	await sleep(175_000)
	const banned = await call('BanPlayer', { serverId, name: 'Dinnerbone', id: null, reason: 'late' }).then(() => 'done', (error) => String(error))
	check('the Core says the ban did not happen', /nconfirmed/.test(banned), banned)
	const from = console_.items.length
	// sudo stops itself when its child stops. Left like that, the kernel sends its group SIGHUP once the Core is gone.
	const states = () => sh('ps', ['-eo', 'pid,ppid,pgid,stat,comm']).out.split('\n').filter((line) => /sudo|java/.test(line)).join('\n')
	console.log(`while frozen:\n${states()}`)
	sh('sudo', ['kill', '-CONT', String(pid)])
	await sleep(500)
	console.log(`after waking Java alone:\n${states()}`)
	const parent = sh('ps', ['-o', 'ppid=', '-p', String(pid)]).out.trim()
	sh('sudo', ['kill', '-CONT', parent])
	await sleep(500)
	console.log(`after waking sudo too:\n${states()}`)
	const since = () => console_.items.slice(from).map((line) => line.text)
	await until('the game to do it late, and to take it back', () => since().some((line) => /unbanned|pardoned/i.test(line)), 40)
	console.log(since().join('\n'))
	check('the game did it late', since().some((line) => /\bbanned (player )?dinnerbone/i.test(line)))
	check('nobody is banned', (await lists()).banned.length === 0 && !/dinnerbone/i.test(await answer('banlist players')))
	await timed('ban again', 'BanPlayer', { name: 'Dinnerbone', id: null, reason: 'again' })
	await sleep(12_000)
	check('the next ban stays', (await lists()).banned.length === 1 && /dinnerbone/i.test(await answer('banlist players')))
	await call('UnbanPlayer', { serverId, id: (await lists()).banned[0].id })
})

/** The Core started again since, which ends every view. */
const look = async () => {
	console_ = watch('WatchConsole', { serverId })
	await until('console lines', () => console_.items.length > 0, 20)
	await sleep(700)
}

let kept
await part('hot backup', async () => {
	await answer('scoreboard objectives add before dummy')
	for (let n = 1; n <= 5; n++) {
		const { backupId } = await call('CreateBackup', { serverId, name: `Hot ${n}` })
		const backup = await until('the backup', async () => (await first('WatchBackups', { serverId })).backups.find((one) => one.id === backupId && ['done', 'error'].includes(one.status)), 120)
		console.log(JSON.stringify(backup).slice(0, 400))
		const zip = path.join(dataDir, 'backups', serverId, `${backupId}.zip`)
		check(`backup ${n} is done`, backup.status === 'done')
		kept ??= backupId
		check(`backup ${n} is on disk`, windows ? fs.existsSync(zip) : sh('sudo', ['test', '-s', zip]).code === 0)
	}
	const lines = await said('save-on', 'aving')
	check('saving is on again', lines.some((line) => /already/i.test(line)), lines.join(' | '))
	console.log(console_.items.filter((line) => /copal-run|sav/i.test(line.text)).slice(-8).map((line) => `    ${line.text}`).join('\n'))
})

await part('the Core stops and comes back', async () => {
	await call('CreateBackup', { serverId, name: 'Cut short' })
	await sleep(1500)
	service('stop')
	await sleep(3000)
	check('Java outlives the Core', processes().some((one) => one.pid === java.pid))
	service('start')
	if (windows) await until('the pipe', () => fs.readdirSync('\\\\.\\pipe\\').some((name) => name.startsWith('amberite-core')), 60)
	await until('the Core', () => call('CheckHealth'), 60)
	check('it still runs, and is the same Java', (await power()) === 'running' && processes().length === 1 && processes()[0].pid === java.pid)
	const again = watch('WatchConsole', { serverId })
	await until('console lines', () => again.items.length > 5, 20)
	await call('SendCommand', { serverId, command: 'list' })
	await until('an answer', () => again.items.some((line) => line.text.includes('players online')), 15)
	check('commands still work', true)
	again.stop()
	console_ = watch('WatchConsole', { serverId })
	await until('console lines', () => console_.items.length > 5, 20)
	const lines = await said('save-on', 'aving')
	check('saving is on after a backup that was cut short', lines.some((line) => /already/i.test(line)), lines.join(' | '))
	console.log(JSON.stringify((await first('WatchBackups', { serverId })).backups.filter((one) => one.name === 'Cut short')).slice(0, 500))
	console.log(console_.items.filter((line) => /copal-run|sav/i.test(line.text)).slice(-8).map((line) => `    ${line.text}`).join('\n'))
})

await part('uninstall refuses while it runs', async () => {
	const refused = admin(core, ['uninstall', '--yes', '--keep-data', '--no-modify-path'])
	console.log(refused.out)
	check('refused', refused.code !== 0 && refused.out.includes(serverId))
	await until('the Core', () => call('CheckHealth'), 60)
})

await part('a crash', async () => {
	const before = processes()[0].pid
	killOutside(before)
	const next = await until('Java to start again', () => processes().find((one) => one.pid !== before), 40)
	check('it starts again after a crash', next !== undefined)
	await ready()
	const crash = (await insight()).lastCrash
	console.log(JSON.stringify(crash).slice(0, 500))
	check('the crash keeps the last lines', crash.lastLines.length > 0)
})

await part('restart', async () => {
	const before = processes()[0].pid
	await setPower('restart')
	await until('another Java', () => processes().find((one) => one.pid !== before), 60)
	await ready()
	check('restarted', true)
})

await part('stop', async () => {
	await setPower('stop')
	check('stops', (await until('it to stop', async () => (await power()) !== 'running' && (await power()) !== 'stopping' && power(), 60)) === 'stopped')
	check('no Java is left', processes().length === 0)
})

await part('restore', async () => {
	if (!kept) return
	await setPower('start')
	await ready()
	await look()
	const added = await answer('scoreboard objectives add after dummy')
	const both = await answer('scoreboard objectives list')
	check('before the restore it has both', /before/.test(both) && /after/.test(both), `${added} | ${both}`)
	await setPower('stop')
	await until('it to stop', async () => (await power()) === 'stopped', 60)
	await call('RestoreBackup', { serverId, backupId: kept })
	const queue = async () => first('WatchBackups', { serverId })
	await until('the backup before the restore', async () => (await queue()).backups.some((one) => one.name === 'Before restore' && one.status === 'done'), 60)
	await sleep(3000)
	console.log(JSON.stringify(await queue()).slice(-700))
	await until('it can start', async () => (await setPower('start'), true), 30)
	await ready()
	await look()
	const objectives = await answer('scoreboard objectives list')
	check('the world is as it was at the backup', /before/.test(objectives) && !/after/.test(objectives), objectives)
	await setPower('stop')
	await until('it to stop', async () => (await power()) === 'stopped', 60)
})

await part('stop while it loads', async () => {
	await setPower('start')
	await setPower('stop')
	check('stops', (await until('it to stop', async () => !['running', 'stopping', 'starting'].includes(await power()) && power(), 120)) === 'stopped')
})

await part('kill', async () => {
	await setPower('start')
	await ready()
	await setPower('kill')
	check('killed', (await until('it to end', async () => !['running', 'stopping'].includes(await power()) && power(), 30)) === 'killed')
	check('no Java is left', processes().length === 0)
})

await part('a crash while the Core is off', async () => {
	await setPower('start')
	await ready()
	service('stop')
	await sleep(2000)
	killOutside(processes()[0].pid)
	service('start')
	if (windows) await until('the pipe', () => fs.readdirSync('\\\\.\\pipe\\').some((name) => name.startsWith('amberite-core')), 60)
	await until('the Core', () => call('CheckHealth'), 60)
	check('recorded as a crash', (await power()) === 'crashed')
})

await part('a port in use', async () => {
	const port = (await server()).net?.port ?? (await server()).net?.gamePort
	console.log('net', JSON.stringify((await server()).net))
	const blocker = (await import('node:net')).createServer().listen(port, '0.0.0.0')
	await sleep(300)
	console.log(sh(core, ['start', 'Proof']).out)
	await until('it to end', async () => (await power()) === 'crashed', 90)
	console.log(sh(core, ['logs', 'Proof', '--problems']).out)
	blocker.close()
	await setPower('stop').catch(() => {})
})

await part('what the Core wrote', async () => {
	console.log(sh(core, ['logs', '--debug', '-n', '60']).out)
})

section('uninstall')
await until('it to be off', async () => !['running', 'stopping', 'starting'].includes(await power()), 60)
const removed = admin(core, ['uninstall', '--yes', '--remove-data', '--no-modify-path'])
console.log(removed.out)
check('uninstalled', removed.code === 0)
console.log(failed === 0 ? '\nALL PASSED' : `\n${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
