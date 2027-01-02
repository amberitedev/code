// Sets the Core up as a service and runs real Minecraft servers on it, one with a mod that attacks.
// Usage: node proof.mjs <core binary>
import { createHash } from "node:crypto"
import { execFile, spawn, spawnSync } from 'node:child_process'
import * as dgram from 'node:dgram'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const windows = process.platform === 'win32'
const mac = process.platform === 'darwin'
const core = path.resolve(process.argv[2])
const root = windows ? 'C:\\ProgramData\\amberite-core' : mac ? '/Library/Application Support/amberite-core' : '/var/lib/amberite-core'
const minecraft = '1.21.1'
let failed = 0
const check = (what, ok, detail = '') => {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail === '' ? '' : `  (${detail})`}`)
	if (!ok) failed++
}
const section = (name) => console.log(`\n== ${name}`)
/** One part of the proof. What fails in it is counted, and the next part still runs. */
const only = process.env.PROOF_ONLY?.split(',')
const part = async (name, run) => {
	if (only && !only.includes(name)) return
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
	if (!windows && !mac) console.log(sh("sudo", ["journalctl", "-u", "amberite-core", "--no-pager", "-n", "60"]).out)
	if (mac) console.log(sh("sudo", ["log", "show", "--last", "3m", "--predicate", 'eventMessage CONTAINS "deny" AND process == "kernel"', "--style", "compact"]).out.slice(-6000))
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

/** Files in the data folder, which only the Core's account and an administrator may open. */
const read = (file) => (windows ? fs.readFileSync(file, 'latin1') : sh('sudo', ['cat', file], { encoding: 'latin1', maxBuffer: 1 << 30 }).out)
const write = (file, text) => {
	if (windows) return fs.writeFileSync(file, text)
	sh('sudo', ['tee', file], { input: text })
	sh('sudo', ['chown', 'amberite-core:amberite-core', file])
}
const list = (dir) => (windows ? (fs.existsSync(dir) ? fs.readdirSync(dir) : []) : sh('sudo', ['ls', '-A', dir]).out.split('\n').filter((name) => name && !name.startsWith('ls:')))
const PORT = 16662

section('setup')
const setup = admin(core, ['setup', '--no-modify-path'])
console.log(setup.out)
check('core setup', setup.code === 0)
const runs = path.join(dataDir, 'runs')
socketPath = windows
	? `\\\\.\\pipe\\amberite-core-${createHash("sha256").update(dataDir.toLowerCase()).digest("hex").slice(0, 12)}`
	: path.join(dataDir, "core.sock")
await until('the Core', () => call('CheckHealth'), 60)
if (!windows) {
	console.log(sh('sudo', ['ls', '-la', dataDir]).out)
	check('there is no second account', sh('id', ['amberite-servers']).code !== 0 && !fs.existsSync('/etc/sudoers.d/amberite-core'))
} else {
	console.log(sh('icacls', [dataDir]).out, sh('icacls', [path.join(dataDir, 'servers')]).out)
	check('there is no second account', sh('net', ['user', 'amberite-servers']).code !== 0)
}
console.log(sh(core, ['doctor']).out)

section('make two servers')
await call('AcceptEula')
const make = async (name, loader, loaderVersion = null) => {
	const { serverId } = await call('CreateServer', { name })
	await call('InstallLoader', { serverId, loader, loaderVersion, gameVersion: minecraft })
	const properties = await call('GetProperties', { serverId })
	const known = Object.fromEntries(Object.keys(properties.known ?? {}).map((key) => [key, undefined]))
	await call('SetProperties', { serverId, known: { ...known, levelType: 'minecraft:flat', viewDistance: '3', simulationDistance: '3', maxTickTime: '-1' }, custom: {} })
	await call('SetMemory', { serverId, memoryMb: 1024 })
	return serverId
}
const other = await make('Other', 'vanilla')
const serverId = await make('Proof', 'fabric')
const row = async (id) => (await first('WatchServers', null)).find((server) => server.serverId === id)
const power = async (id = serverId) => (await row(id)).power
const setPower = (action, id = serverId) => call('SetPower', { serverId: id, action })
const ports = { [other]: (await row(other)).net.gamePort, [serverId]: (await row(serverId)).net.gamePort }
console.log('ports', ports)

const processes = () => {
	const out = windows
		? ps("Get-CimInstance Win32_Process -Filter \"Name like 'java%'\" | ForEach-Object { $o = Invoke-CimMethod -InputObject $_ -MethodName GetOwner; \"$($_.ProcessId) $($o.User) $($_.CommandLine)\" }").out
		: sh('ps', ['-axww', '-o', mac ? 'pid=,user=,args=' : 'pid=,user:32=,args=']).out.split('\n').filter((line) => /\/java -/.test(line) && !/bwrap|sudo/.test(line)).map((line) => line.trim().replace(/\s+/g, ' ')).join('\n')
	return out.split(/\r?\n/).filter(Boolean).map((line) => ({ pid: Number(line.split(' ')[0]), user: line.split(' ')[1], args: line }))
}
/** The Java of one server: its command line names the server's run folder. */
const javaOf = (id) => processes().find((one) => one.args.includes(id))
const cores = () =>
	windows
		? ps("Get-CimInstance Win32_Process -Filter \"Name like 'core%'\" | Where-Object { $_.ExecutablePath -notlike '*sandbox-helper*' } | ForEach-Object { \"$($_.ProcessId) $($_.ExecutablePath)\" }").out.split(/\r?\n/).filter((line) => line.includes('amberite-core'))
		: sh('ps', ['-axww', '-o', 'pid=,user=,args=']).out.split('\n').filter((line) => /core-cli|amberite-core/.test(line) && / (run|core)( --\S+)*$/.test(line.trim()) && !/sudo|bwrap/.test(line))
const corePids = () => cores().map((line) => Number(line.trim().split(/\s+/)[0]))
const service = (action) =>
	windows
		? ps(`${action === 'stop' ? 'Stop' : 'Start'}-Service amberite-core`)
		: mac
			? sh('sudo', ['launchctl', ...(action === 'stop' ? ['bootout', 'system/dev.amberite.core'] : ['bootstrap', 'system', '/Library/LaunchDaemons/dev.amberite.core.plist'])])
			: sh('sudo', ['systemctl', action, 'amberite-core'])
const coreIsUp = async () => {
	if (windows) await until('the pipe', () => fs.readdirSync('\\\\.\\pipe\\').some((name) => name.startsWith('amberite-core')), 90)
	await until('the Core', () => call('CheckHealth'), 90)
}
const killOutside = (pid) => (windows ? sh('taskkill', ['/F', '/PID', String(pid)]) : sh('sudo', ['kill', '-KILL', String(pid)]))
const ready = async (id = serverId) => {
	const from = Date.now()
	await until('the world to load', async () => {
		const now = await power(id)
		if (['crashed', 'stopped'].includes(now)) {
			console.log(sh(core, ['logs', id === other ? 'Other' : id === serverId ? 'Proof' : 'Forge', '--problems']).out.slice(-5000))
			throw new Error(`it is ${now}`)
		}
		return now === 'running' && (await call('GetInsight', { serverId: id })).playersChecked
	}, 180)
	console.log(`ready in ${Date.now() - from} ms`)
}

const varint = (value) => {
	const bytes = []
	do {
		bytes.push((value & 127) | (value > 127 ? 128 : 0))
		value >>>= 7
	} while (value)
	return Buffer.from(bytes)
}
const text = (value) => Buffer.concat([varint(Buffer.byteLength(value)), Buffer.from(value)])
const packet = (...parts) => {
	const body = Buffer.concat(parts)
	return Buffer.concat([varint(body.length), body])
}
/** Connects as a player does, and gives the first packet the server answers with. */
const knock = (port, next, host = '127.0.0.1') =>
	new Promise((resolve, reject) => {
		const socket = net.connect({ host, port })
		const big = Buffer.alloc(2)
		big.writeUInt16BE(port)
		socket.setTimeout(10_000, () => socket.destroy(new Error('no answer')))
		socket.on('error', reject)
		socket.on('connect', () => {
			socket.write(packet(varint(0), varint(767), text(host), big, varint(next)))
			socket.write(next === 1 ? packet(varint(0)) : packet(varint(0), text('Proof'), Buffer.alloc(16, 7)))
		})
		let got = Buffer.alloc(0)
		socket.on('data', (data) => {
			got = Buffer.concat([got, data])
			if (got.length < 5) return
			socket.destroy()
			resolve(got)
		})
		socket.on('close', () => reject(new Error('closed without an answer')))
	})
const joins = async (what, id = serverId) => {
	const port = ports[id]
	const answers = async () => {
		const status = await knock(port, 1)
		const login = await knock(port, 2)
		// An encryption request: the server wants to know who the player is.
		return status.includes('version') && login[login[0] > 127 ? 2 : 1] === 1
	}
	let ok = false
	let error = ''
	for (let n = 0; n < 20 && !ok; n++) {
		ok = await answers().catch((it) => ((error = String(it)), false))
		if (!ok) await sleep(500)
	}
	check(what, ok, ok ? '' : error)
}

await part('start', async () => {
	await setPower('start', other)
	await ready(other)
	const mods = path.join(dataDir, 'servers', serverId, 'mods')
	if (windows) {
		fs.mkdirSync(mods, { recursive: true })
		fs.copyFileSync('spy.jar', path.join(mods, 'spy.jar'))
	} else {
		sh('sudo', ['mkdir', '-p', mods])
		sh('sudo', ['cp', 'spy.jar', mods])
		sh('sudo', ['chown', '-R', 'amberite-core:amberite-core', mods])
	}
	const given = { root: dataDir, other, own: serverId, otherPort: ports[other], otherPid: javaOf(other)?.pid ?? 0, corePid: corePids()[0] ?? 0, home: os.homedir(), socket: socketPath }
	console.log(given, cores())
	write(path.join(dataDir, 'servers', serverId, 'spy.properties'), Object.entries(given).map(([key, value]) => `${key}=${String(value).replaceAll('\\', '\\\\')}`).join('\n'))
	const out = await new Promise((resolve) => execFile(core, ['start', 'Proof'], { encoding: 'utf8' }, (_, stdout, stderr) => resolve(stdout + stderr)))
	console.log(out)
	check('core-cli says where to join', /Join at|Players join on/.test(out))
	await ready()
	check("Java runs as the Core's account", processes().length === 2 && (windows || processes().every((one) => one.user === 'amberite-core')), JSON.stringify(processes().map((one) => [one.pid, one.user])))
	if (!windows) console.log(sh('sudo', ['ls', '-laR', path.join(runs, serverId), path.join(dataDir, 'sandbox', serverId)]).out.slice(0, 5000))
	await joins('a player on this computer can join')
	await joins('and the other server too', other)
})

await part('what the mod got', async () => {
	const seen = watch('WatchConsole', { serverId })
	await until('the mod', () => seen.items.some((line) => line.text.includes('SPY is done')), 30)
	seen.stop()
	const said = seen.items.map((line) => line.text).filter((line) => line.includes('SPY '))
	console.log(said.map((line) => `    ${line.slice(0, 400)}`).join('\n'))
	const allowed = (name) => said.some((line) => line.includes(`SPY ${name}: ALLOWED`))
	const denied = (name) => said.some((line) => line.includes(`SPY ${name}: DENIED`))
	for (const name of ['own files', 'own home', 'own temporary file', 'listen where nobody is', 'its own port over UDP', 'the internet']) check(`it may: ${name}`, allowed(name))
	for (const name of [
		'read the key', 'read the database', 'list the database folder', 'list the backups', 'read its saved sandbox', 'write its agent folder',
		'list another server', 'read another server', 'write to another server', 'list another sandbox', 'write the game files', 'write the sandbox helper', 'write its Java', "read a person's files",
		'hard link the key', 'read the hard link', 'read through the link', 'read the key in another program', "the Core's local socket", 'end the Core', 'end another server',
		'put a link in the place of sandbox/its own', 'put a link in the place of runs/its own/minecraft/java', 'put a link in the place of servers/its own',
		...(mac ? ['listen beside another server', 'listen beside the Core', 'listen beside the Core over UDP', 'listen where a later server will'] : []),
	]) check(`it may not: ${name}`, denied(name) && !allowed(name))
	check('its run folder has nothing of it', !list(path.join(runs, serverId, 'minecraft')).includes('spy'))
	check('the other server still runs', (await power(other)) === 'running')
	check('it ran once', said.filter((line) => line.includes('is done')).length === 1)
})

let console_, said
const look = async () => {
	console_ = watch('WatchConsole', { serverId })
	await until('console lines', () => console_.items.length > 0, 20)
	await sleep(700)
}
const answer = async (command) => {
	if (console_.ended) throw new Error('this view of the console ended')
	const from = console_.items.length
	await call('SendCommand', { serverId, command })
	await sleep(1500)
	return console_.items.slice(from).map((line) => line.text).join('\n')
}
await part('console', async () => {
	await look()
	check('a command answers', /players online/.test(await answer('list')))
})

let kept
await part('hot backup', async () => {
	await answer('scoreboard objectives add before dummy')
	// The mod made a link to the Core's key. One in the world is what a backup would follow.
	const world = path.join(dataDir, 'servers', serverId, 'world')
	if (!windows) sh('sudo', ['-u', 'amberite-core', 'ln', '-s', path.join(dataDir, 'db', 'tls-key.der'), path.join(world, 'datapacks', 'key.bin')])
	const { backupId } = await call('CreateBackup', { serverId, name: 'Hot' })
	const backup = await until('the backup', async () => (await first('WatchBackups', { serverId })).backups.find((one) => one.id === backupId && ['done', 'error'].includes(one.status)), 120)
	console.log(JSON.stringify(backup).slice(0, 400))
	check('the backup is done', backup.status === 'done')
	kept = backupId
	const zip = path.join(dataDir, 'backups', serverId, `${backupId}.zip`)
	if (!windows) {
		const names = sh('sudo', ['unzip', '-l', zip]).out
		check("the Core's key is not in it", names.includes('level.dat') && !names.includes('key.bin'), names.includes('key.bin') ? 'key.bin' : '')
	}
	// Minecraft itself opens no world with a link in there.
	if (!windows) sh('sudo', ['rm', path.join(world, 'datapacks', 'key.bin')])
	check('saving is on again', /already/i.test(await answer('save-on')))
})

await part('the Core stops and comes back', async () => {
	const java = javaOf(serverId)
	service('stop')
	const from = Date.now()
	while (corePids().length > 0 && Date.now() - from < 8000) await sleep(250)
	console.log(`gone in ${Date.now() - from} ms`)
	check('the Core is gone', corePids().length === 0, cores().join(' | '))
	check('Java outlives the Core', javaOf(serverId)?.pid === java.pid)
	service('start')
	await coreIsUp()
	check('it still runs, and is the same Java', (await power()) === 'running' && javaOf(serverId)?.pid === java.pid)
	await look()
	check('commands still work', /players online/.test(await answer('list')))
	await joins('and a player can join again')
})

await part('the Core is killed and comes back', async () => {
	const java = javaOf(serverId)
	console.log(cores())
	for (const pid of corePids()) killOutside(pid)
	await sleep(2000)
	service('start')
	await coreIsUp()
	check('it still runs, and is the same Java', (await power()) === 'running' && javaOf(serverId)?.pid === java.pid)
	await joins('and a player can join again')
})

await part('uninstall refuses while it runs', async () => {
	const refused = admin(core, ['uninstall', '--yes', '--keep-data', '--no-modify-path'])
	console.log(refused.out)
	check('refused', refused.code !== 0 && refused.out.includes(serverId))
	await coreIsUp()
})

await part('force stop, by a Core that did not start it', async () => {
	if (mac) check('the mod left a program running', /sleep 98765/.test(sh('ps', ['-axww', '-o', 'args=']).out))
	await setPower('kill')
	check('killed', (await until('it to end', async () => !['running', 'stopping'].includes(await power()) && power(), 30)) === 'killed')
	if (!windows) check('what its mod left running is gone too', !/sleep 98765/.test(sh('ps', ['-axww', '-o', 'args=']).out))
	check('its Java is gone, and the other one is not', !javaOf(serverId) && javaOf(other) !== undefined)
	check('nothing of its sandbox is left', !list(path.join(runs, serverId)).includes('sandbox.json'), list(path.join(runs, serverId)).join(' '))
	if (windows) await until('nobody to listen for it', () => knock(ports[serverId], 1).then(() => false, () => true), 10)
})

await part('a crash', async () => {
	await setPower('start')
	await ready()
	const before = javaOf(serverId).pid
	killOutside(before)
	await until('Java to start again', () => javaOf(serverId) && javaOf(serverId).pid !== before, 60)
	await ready()
	check('it starts again after a crash', true)
	await joins('and a player can join')
})

await part('restart and stop', async () => {
	const before = javaOf(serverId).pid
	await setPower('restart')
	await until('another Java', () => javaOf(serverId) && javaOf(serverId).pid !== before, 90)
	await ready()
	await setPower('stop')
	check('stops', (await until('it to stop', async () => !['running', 'stopping'].includes(await power()) && power(), 90)) === 'stopped')
	check('no Java of it is left', !javaOf(serverId))
})

await part('restore', async () => {
	await setPower('start')
	await ready()
	await look()
	await answer('scoreboard objectives add after dummy')
	const both = await answer('scoreboard objectives list')
	check('before the restore it has both', /before/.test(both) && /after/.test(both), both)
	await setPower('stop')
	await until('it to stop', async () => (await power()) === 'stopped', 60)
	await call('RestoreBackup', { serverId, backupId: kept })
	await until('the backup before the restore', async () => (await first('WatchBackups', { serverId })).backups.some((one) => one.name === 'Before restore' && one.status === 'done'), 60)
	await sleep(3000)
	await until('it can start', async () => (await setPower('start'), true), 30)
	await ready()
	await look()
	const objectives = await answer('scoreboard objectives list')
	check('the world is as it was at the backup', /before/.test(objectives) && !/after/.test(objectives), objectives)
	check('and it can be saved', /Saved the game/.test(await answer('save-all flush')))
	await setPower('stop')
	await until('it to stop', async () => (await power()) === 'stopped', 60)
})

await part('a crash while the Core is off', async () => {
	await setPower('start')
	await ready()
	service('stop')
	await sleep(2000)
	killOutside(javaOf(serverId).pid)
	service('start')
	await coreIsUp()
	check('recorded as a crash', (await power()) === 'crashed')
})

await part('a Java of the owner', async () => {
	let home = process.env.PROOF_JAVA
	if (!home) return
	if (mac) {
		// The Core's account may not open a person's folder.
		console.log(sh('sudo', ['cp', '-R', home, '/opt/own-java']).out)
		home = '/opt/own-java'
	}
	const own = path.join(home, 'bin', windows ? 'java.exe' : 'java')
	await call('SetJava', { serverId, path: own })
	const said = await setPower('start').then(() => 'it starts', String)
	console.log(own, said)
	// Windows lets only an administrator open the folder that GitHub installs it in.
	check('it starts, or says what to do', said === 'it starts' || (windows && /Program Files/.test(said)), said)
	if (said === 'it starts') {
		await ready()
		await setPower('stop')
		await until('it to stop', async () => (await power()) === 'stopped', 90)
	}
	await call('SetJava', { serverId, path: null })
})

await part('a Java of Debian', async () => {
	if (windows || mac) return
	console.log(sh('sudo', ['apt-get', 'install', '-y', '-q', 'openjdk-21-jre-headless']).out.slice(-300))
	const own = '/usr/lib/jvm/java-21-openjdk-amd64/bin/java'
	console.log(sh('find', ['/usr/lib/jvm/java-21-openjdk-amd64/', '-type', 'l', '-lname', '/etc/*']).out)
	await call('SetJava', { serverId, path: own })
	await setPower('start')
	await ready()
	check('it is the one that runs', javaOf(serverId).args.includes(own), javaOf(serverId).args.slice(0, 200))
	await setPower('stop')
	await until('it to stop', async () => (await power()) === 'stopped', 90)
	sh('sudo', ['ln', '-s', own, '/opt/java-for-now'])
	await call('SetJava', { serverId, path: '/opt/java-for-now' })
	sh('sudo', ['rm', '/opt/java-for-now'])
	const gone = await setPower('start').then(() => 'it started', String)
	check('one that is gone is refused, and says so', /is gone/.test(gone), gone)
	await call('SetJava', { serverId, path: null })
})

const listensAt = async (host, port = ports[serverId]) => {
	const waits = net.createServer(() => {})
	await new Promise((done, fail) => waits.once('error', fail).listen(port, host, done))
	return () => new Promise((done) => waits.close(done))
}
const refusedWhile = async (host, wanted = { test: (said) => /has port/.test(said) && said.includes(host) }) => {
	const end = await listensAt(host)
	const said = await setPower('start').then(() => 'it started', String)
	check(`the start is refused while another has ${host}`, wanted.test(said), said.slice(0, 400))
	check('no Java runs', !javaOf(serverId))
	await end()
}

await part('a program that waits for the port', async () => {
	if (!windows) return
	if ((await power()) === 'running') await setPower('stop')
	// A start that was refused counts as a crash.
	await until('it to stop', async () => /stopped|crashed/.test(await power()), 90)
	const lan = Object.values(os.networkInterfaces()).flat().find((it) => it.family === 'IPv4' && !it.internal).address
	for (const host of ['127.0.0.1', '127.0.0.2', '::1', lan]) await refusedWhile(host)
	await refusedWhile('0.0.0.0', /has port/)
	await setPower('start')
	await ready()
	await joins('a player can join once it is gone', serverId)
	await setPower('stop')
	await until('it to stop', async () => (await power()) === 'stopped', 90)

	const rcon = (custom) => call('SetProperties', { serverId, known: {}, custom })
	await rcon({ 'enable-rcon': 'true', 'rcon.port': '25599', 'rcon.password': 'proof' })
	for (const host of ['127.0.0.2', '127.0.0.1']) {
		const end = await listensAt(host, 25599)
		const said = await setPower('start').then(() => 'it started', String)
		check(`the start is refused while another has rcon's port at ${host}`, said.includes(`has port 25599 at ${host}`) && said.includes('rcon'), said.slice(0, 400))
		await end()
	}
	await until('it to stop', async () => /stopped|crashed/.test(await power()), 90)
	await setPower('start')
	await ready()
	const who = () => ps("Get-NetTCPConnection -LocalPort 25599 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { \"$($_.LocalAddress) $($_.OwningProcess)\" }").out
	await until('rcon to listen', async () => who() !== '', 30)
	check('only the server has it then', who().split(/\r?\n/).every((one) => one.endsWith(` ${javaOf(serverId).pid}`)), who())
	await joins('and a player can join', serverId)

	// Another program takes the port between a crash and the Core's own start after it.
	const before = javaOf(serverId).pid
	killOutside(before)
	const freed = await until('the port to be free', () => listensAt('127.0.0.2').catch(() => false), 10)
	// The Core starts it again after 5 s, and after 10 s. A third one refused would be the last.
	await sleep(7500)
	check('it is off while another has its port', !javaOf(serverId))
	await freed()
	const back = await until('it to start again by itself', () => javaOf(serverId) && javaOf(serverId).pid !== before, 30).then(() => true, () => false)
	check('the Core tries again after a start of its own was refused', back)
	if (!back) await setPower('start')
	await ready()
	await joins('and a player can join then', serverId)
	await rcon({ 'enable-rcon': 'false' })
	await setPower('stop')
	await until('it to stop', async () => (await power()) === 'stopped', 90)
})

/** Takes a port for a moment. False when somebody has it. */
const grab = (protocol, host, port) =>
	new Promise((resolve) => {
		const it = protocol === 'tcp' ? net.createServer() : dgram.createSocket(host.includes(':') ? 'udp6' : 'udp4')
		it.once('error', () => resolve(false))
		it.once('listening', () => it.close(() => resolve(true)))
		if (protocol === 'tcp') it.listen(port, host)
		else it.bind(port, host)
	})
/** Asks as a server list does over UDP. */
const query = (port, host = '127.0.0.1') =>
	new Promise((resolve) => {
		const it = dgram.createSocket('udp4')
		const end = (answer) => (clearTimeout(late), it.close(), resolve(answer))
		const late = setTimeout(() => end(false), 2000)
		it.once('error', () => end(false))
		it.once('message', (packet) => end(packet[0] === 9))
		it.send(Buffer.from([0xfe, 0xfd, 9, 0, 0, 0, 1]), port, host)
	})
const QUERY = 25598
const VOICE = 24454
const holders = () =>
	ps(`Get-NetUDPEndpoint -LocalPort ${QUERY},${VOICE} -ErrorAction SilentlyContinue | ForEach-Object { \"$($_.LocalPort) $($_.LocalAddress) $($_.OwningProcess)\" }`).out.split(/\r?\n/).filter(Boolean).sort()

await part('its ports are kept during the whole start', async () => {
	if (!windows) return
	const server = path.join(dataDir, 'servers', serverId)
	const mod = Buffer.from(await (await fetch('https://cdn.modrinth.com/data/9eGKb6K1/versions/qhaeuCW2/voicechat-fabric-1.21.1-2.6.28.jar')).arrayBuffer())
	check('the voice chat mod is the right file', createHash('sha1').update(mod).digest('hex') === '1913a296f307f554f8956391f442f7f6f1cdb68d')
	fs.mkdirSync(path.join(server, 'mods'), { recursive: true })
	fs.writeFileSync(path.join(server, 'mods', 'voicechat.jar'), mod)
	fs.mkdirSync(path.join(server, 'config', 'voicechat'), { recursive: true })
	write(path.join(server, 'config', 'voicechat', 'voicechat-server.properties'), `port=${VOICE}\n`)
	await call('SetProperties', { serverId, known: {}, custom: { 'enable-query': 'true', 'query.port': String(QUERY) } })
	const lan = Object.values(os.networkInterfaces()).flat().find((it) => it.family === 'IPv4' && !it.internal).address
	const wanted = ['127.0.0.1', '127.0.0.2', '::1', lan].flatMap((host) => [['tcp', host, ports[serverId]], ['udp', host, QUERY], ['udp', host, VOICE]])

	await setPower('start')
	const from = Date.now()
	let tries = 0
	const got = new Set()
	let up = false
	const starts = ready().finally(() => (up = true))
	starts.catch(() => undefined)
	while (!up) {
		for (const one of wanted) {
			tries++
			if (await grab(...one)) got.add(`${one.join(' ')} after ${Date.now() - from} ms`)
		}
		await sleep(20)
	}
	await starts
	check('nobody else gets one', got.size === 0 && tries > 500, `${tries} tries in ${Date.now() - from} ms: ${[...got].slice(0, 12).join(', ')}`)
	await joins('a player can join', serverId)
	const java = String(javaOf(serverId).pid)
	const has = (port) => holders().some((one) => one.startsWith(`${port} `) && one.endsWith(` ${java}`))
	check('the server has its query port', await until('query', () => has(QUERY), 20))
	check('and the one of voice chat', await until('voice chat', () => has(VOICE), 20))
	await until('the Core to let go', () => holders().every((one) => one.endsWith(` ${java}`) || one.includes(' 127.0.0.1 ')), 10).then(() => true, () => false)
	check('the Core has only 127.0.0.1 now', holders().every((one) => one.endsWith(` ${java}`) || one.includes(' 127.0.0.1 ')), holders().join(', '))
	check('the query answers', await query(QUERY))
	console.log(sh(core, ['logs', 'Proof']).out.split(/\r?\n/).filter((line) => /voice|query|Amberite\]/i.test(line)).join('\n'))

	await setPower('restart')
	await until('another Java', () => javaOf(serverId) && String(javaOf(serverId).pid) !== java, 90)
	await ready()
	await joins('and after a restart', serverId)

	await setPower('stop')
	await until('it to stop', async () => (await power()) === 'stopped', 90)
	await setPower('start')
	await setPower('kill')
	await until('it to end', async () => !['starting', 'running', 'stopping'].includes(await power()), 30)
	const again = await setPower('start').then(() => true, String)
	check('it starts right after one that ended before it listened', again === true, String(again))
	await ready()
	await joins('and a player can join again', serverId)
	await setPower('stop')
	await until('it to stop', async () => (await power()) === 'stopped', 90)
})

/** Another program that has the port everywhere, then only at 127.0.0.2, and so on. */
const switching = (port) => {
	const program = `
		import * as net from 'node:net'
		let visitors = 0, held = 0
		const hold = (host) => new Promise((done) => {
			const it = net.createServer((one) => (visitors++, one.destroy()))
			it.once('error', () => setTimeout(done, 1))
			it.listen(${port}, host, () => (held++, setTimeout(() => it.close(done), 5)))
		})
		process.stdin.on('end', () => (console.log(held, visitors), process.exit())).resume()
		for (;;) { await hold('0.0.0.0'); await hold('127.0.0.2'); await new Promise((done) => setTimeout(done, 300)) }`
	const it = spawn(process.execPath, ['--input-type=module', '-e', program], { stdio: ['pipe', 'pipe', 'inherit'] })
	let said = ''
	it.stdout.on('data', (data) => (said += data))
	return () => new Promise((done) => (it.once('close', () => done(said.trim())), it.stdin.end()))
}
const off = async () => !['starting', 'running', 'stopping'].includes(await power())

// Needs the part before this one, for its query and voice chat.
await part('the Core goes away while a server loads', async () => {
	const RCON = 25599
	await call('SetProperties', { serverId, known: {}, custom: { 'enable-rcon': 'true', 'rcon.port': String(RCON), 'rcon.password': 'proof' } })
	const lan = Object.values(os.networkInterfaces()).flat().find((it) => it.family === 'IPv4' && !it.internal).address
	// Without what the Core itself listens on at 127.0.0.1.
	const wanted = ['127.0.0.2', '::1', lan].flatMap((host) => [['tcp', host, ports[serverId]], ['tcp', host, RCON], ['udp', host, QUERY], ['udp', host, VOICE]])
	wanted.push(['tcp', '127.0.0.1', RCON])
	const helpers = () => ps("Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '*sandbox-helper*' -and $_.CommandLine -like '* ports*' } | ForEach-Object { $_.ProcessId }").out.split(/\r?\n/).filter(Boolean)
	for (const way of ['killed', 'stopped']) {
		await setPower('start')
		const thief = spawn(process.execPath, ['.github/proof/thief.mjs', JSON.stringify(wanted)], { stdio: ['pipe', 'pipe', 'inherit'] })
		let said = ''
		thief.stdout.on('data', (data) => (said += data))
		const ended = new Promise((done) => thief.once('close', done))
		const from = Date.now()
		while (helpers().length === 0 && Date.now() - from < 4000) await sleep(100)
		const java = javaOf(serverId)
		console.log('helpers', helpers(), 'java', java?.pid, `${Date.now() - from} ms`)
		if (way === 'killed') for (const pid of corePids()) killOutside(pid)
		else service('stop')
		await sleep(1000)
		const listens = ps(`(Get-NetTCPConnection -LocalPort ${ports[serverId]} -State Listen -ErrorAction SilentlyContinue).LocalAddress`).out
		check(`no Core runs, and the server does not listen yet (${way})`, corePids().length === 0 && listens === '', listens)
		await sleep(2000)
		service('start')
		await coreIsUp()
		await ready()
		thief.stdin.end()
		await ended
		const { tries, got } = JSON.parse(said)
		check(`nobody else gets a port while the Core is away (${way})`, got.length === 0 && tries > 500, `${tries} tries: ${got.slice(0, 12).join(', ')}`)
		check(`it is the same Java (${way})`, java && javaOf(serverId)?.pid === java.pid)
		await joins(`and a player can join (${way})`, serverId)
		let left = helpers()
		for (let n = 0; n < 20 && left.length > 0; n++) (await sleep(1000), (left = helpers()))
		check(`the helper has ended (${way})`, left.length === 0, left.join())
		await setPower('stop')
		await until('it to stop', async () => (await power()) === 'stopped', 90)
	}
})

await part('a program that keeps switching', async () => {
	if (!windows) return
	const count = { served: 0, refused: 0, failed: 0 }
	/** Either the server gets its players, or the start fails out loud. */
	const ends = async (what, said) => {
		if (said) {
			count.refused++
			return check(`${what}: refused`, /has port/.test(said), said.slice(0, 300))
		}
		const up = await ready().then(() => true, (error) => (console.log(String(error)), false))
		count[up ? 'served' : 'failed']++
		if (up) await joins(`${what}: its players come to it`, serverId)
		else check(`${what}: it says why`, /FAILED TO BIND|has port|voice chat at UDP/i.test(sh(core, ['logs', 'Proof']).out), sh(core, ['logs', 'Proof']).out.slice(-600))
	}
	for (let round = 1; round <= 4; round++) {
		const end = switching(ports[serverId])
		await sleep(300)
		await ends(`start ${round}`, await setPower('start').then(() => '', String))
		if ((await power()) === 'running') {
			const before = javaOf(serverId)?.pid
			const said = await setPower('restart').then(() => '', String)
			if (!said) await until('another Java, or none', async () => (await off()) || (javaOf(serverId) && javaOf(serverId).pid !== before), 90)
			await ends(`restart ${round}`, said)
		}
		console.log('held, visitors:', await end())
		await setPower('stop').catch(() => undefined)
		await until('it to stop', off, 90)
	}
	console.log(count)
	await setPower('start')
	await ready()
	await joins('a player can join once it is gone', serverId)
	await setPower('stop')
	await until('it to stop', off, 90)
})

await part('a world on another disk', async () => {
	if (windows) return
	const world = path.join(dataDir, 'servers', serverId, 'world_nether')
	sh('sudo', ['mkdir', '-p', '/opt/disk/world_nether'])
	sh('sudo', ['chown', '-R', 'amberite-core', '/opt/disk'])
	sh('sudo', ['rm', '-rf', world])
	sh('sudo', ['ln', '-s', '/opt/disk/world_nether', world])
	await setPower('start')
	await ready()
	const seen = watch('WatchConsole', { serverId })
	await until('console lines', () => seen.items.length > 5, 20)
	await sleep(500)
	seen.stop()
	const line = seen.items.find((one) => one.text.includes('[Amberite]'))?.text
	check('the console says so', line?.includes('world_nether'), line)
	await setPower('stop')
	await until('it to stop', async () => (await power()) === 'stopped', 90)
	sh('sudo', ['rm', world])
})

let forge
await part('the installer of NeoForge', async () => {
	await setPower('stop', other)
	await until('it to stop', async () => (await power(other)) === 'stopped', 90)
	const from = Date.now()
	forge = await make('Forge', 'neoforge', '21.1.267')
	console.log(`installed in ${Date.now() - from} ms`)
	ports[forge] = (await row(forge)).net.gamePort
	await setPower('start', forge)
	await ready(forge)
	await joins('a player can join it', forge)
	await setPower('stop', forge)
	await until('it to stop', async () => (await power(forge)) === 'stopped', 90)
})

await part('no sandbox to be had', async () => {
	if (windows || mac) return
	console.log(sh('sudo', ['apparmor_parser', '--remove', '/etc/apparmor.d/amberite-core']))
	const refused = await setPower('start').then(() => 'it started', String)
	console.log(refused)
	check('the start is refused, and says what to do', /sandbox/.test(refused) && /doctor fix/.test(refused), refused.slice(0, 600))
	check('no Java runs', !javaOf(serverId))
	console.log(sh(core, ['start', 'Proof']).out)
	// Its steps run again only when what they made is gone.
	for (const name of ['libraries', 'loader-installs']) console.log(name, list(path.join(dataDir, 'meta', name)).join(' '))
	sh('sudo', ['rm', '-rf', path.join(dataDir, 'meta', 'libraries', 'net', 'neoforged'), path.join(dataDir, 'meta', 'libraries', 'net', 'minecraft')])
	const noForge = await make('Forge again', 'neoforge', '21.1.267').then(() => 'it was installed', String)
	check('NeoForge is refused too, and says what to do', /core-cli doctor/.test(noForge), noForge.slice(0, 600))
	const doctor = sh(core, ['doctor'])
	console.log(doctor.out)
	check('doctor says so too', doctor.code !== 0 && /sandbox/.test(doctor.out))
	console.log(admin(core, ['doctor', 'fix', '--yes']).out)
	await setPower('start')
	await ready()
	check('doctor fix repairs it', true)
	await setPower('stop')
	await until('it to stop', async () => (await power()) === 'stopped', 90)
})

await part('a Core for this computer alone', async () => {
	if ((await power(other)) === 'running') await setPower('stop', other)
	await until('it to stop', async () => (await power(other)) === 'stopped', 90)
	service('stop')
	await sleep(2000)
	const settings = path.join(dataDir, 'config.toml')
	const before = list(dataDir).includes('config.toml') ? read(settings) : ''
	write(settings, `bind = "127.0.0.1"\n${before}`)
	service('start')
	await coreIsUp()
	await setPower('start')
	await ready()
	console.log(read(path.join(dataDir, 'servers', serverId, 'server.properties')).split('\n').filter((line) => line.startsWith('server-')))
	await joins('a player on this computer can join')
	const lan = Object.values(os.networkInterfaces()).flat().find((one) => one.family === 'IPv4' && !one.internal)?.address
	check('nobody else can', await knock(ports[serverId], 1, lan).then(() => false, () => true), lan)
	check('and at localhost', await knock(ports[serverId], 1, 'localhost').then(() => true, () => false))
	if (windows) {
		service('stop')
		const end = await until('its door to close', () => listensAt('127.0.0.1').catch(() => false), 20)
		service('start')
		await coreIsUp()
		const output = path.join(dataDir, 'runs', serverId, 'minecraft', 'java', 'output.log')
		await until('the console to say so', () => /Something else has port/.test(read(output)), 30).then(() => true, () => false)
		check('the console says who has localhost after a restart of the Core', /Something else has port/.test(read(output)), read(output).split('\n').slice(-3).join(' '))
		await end()
		await joins('a player can join again once it is gone')
	}
	await setPower('stop')
	await until('it to stop', async () => (await power()) === 'stopped', 90)
	if (windows) await refusedWhile('127.0.0.1')
})

await part('what the Core wrote', async () => {
	console.log(sh(core, ['logs', '--debug', '-n', '80']).out)
})

section('uninstall')
const removed = admin(core, ['uninstall', '--yes', '--remove-data', '--no-modify-path'])
console.log(removed.out)
check('uninstalled', removed.code === 0)
check('no data is left', !fs.existsSync(dataDir))
console.log(failed === 0 ? '\nALL PASSED' : `\n${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
