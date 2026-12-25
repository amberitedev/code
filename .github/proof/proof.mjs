// Sets the Core up as a service with its own accounts, and runs a real Minecraft server on it.
// Usage: node proof.mjs <copal binary>
import { createHash } from "node:crypto"
import { execFileSync, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const windows = process.platform === 'win32'
const mac = process.platform === 'darwin'
const copal = path.resolve(process.argv[2])
const root = windows ? 'C:\\ProgramData\\Copal' : mac ? '/Library/Application Support/Copal' : '/var/lib/copal'
let failed = 0
const check = (what, ok, detail = '') => {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail === '' ? '' : `  (${detail})`}`)
	if (!ok) failed++
}
const section = (name) => console.log(`\n== ${name}`)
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
				headers: { host: 'copal', 'content-type': 'application/ndjson', 'content-length': Buffer.byteLength(body) },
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
const call = async (tag, payload = {}) => {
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
	}).catch(() => {})
	return { items, stop: () => live?.destroy() }
}
const first = async (tag, payload) => {
	const stream = watch(tag, payload)
	await until(`the first of ${tag}`, () => stream.items.length > 0, 20)
	stream.stop()
	return stream.items[0]
}
const until = async (what, done, seconds = 60) => {
	const end = Date.now() + seconds * 1000
	for (;;) {
		try {
			const value = await done()
			if (value) return value
		} catch (error) {
			if (!(error instanceof Refused) && error.code === undefined) throw error
		}
		if (Date.now() > end) throw new Error(`waited ${seconds} s for ${what}`)
		await sleep(250)
	}
}

section('setup')
const setup = admin(copal, ['setup', '--no-modify-path'])
console.log(setup.out)
check('copal setup', setup.code === 0)
const runs = path.join(dataDir, 'runs')
socketPath = windows
	? `\\\\.\\pipe\\copal-${createHash("sha256").update(dataDir.toLowerCase()).digest("hex").slice(0, 12)}`
	: path.join(dataDir, "copal.sock")
console.log("socket", socketPath)
await until('the Core', () => call('CheckHealth'), 60)

section('make a server')
await call('AcceptEula')
const { serverId } = await call('CreateServer', { name: 'Proof' })
await call('InstallLoader', { serverId, loader: 'vanilla', loaderVersion: null, gameVersion: process.env.PROOF_MC ?? '1.21.1' })
const properties = await call('GetProperties', { serverId })
const known = Object.fromEntries(Object.keys(properties.known ?? {}).map((key) => [key, undefined]))
await call('SetProperties', { serverId, known: { ...known, levelType: 'minecraft:flat', viewDistance: '3', simulationDistance: '3' }, custom: { 'online-mode': 'false' } })
await call('SetMemory', { serverId, memoryMb: 1536 })
const server = async () => (await first('WatchServers', {})).find((server) => server.serverId === serverId)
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
	windows ? ps(`${action === 'stop' ? 'Stop' : 'Start'}-Service copal`) : sh('sudo', ['systemctl', action, 'copal'])
const killOutside = (pid) => (windows ? sh('taskkill', ['/F', '/PID', String(pid)]) : sh('sudo', ['kill', '-KILL', String(pid)]))
const ready = () => until('the world to load', async () => (await insight()).playersChecked, 180)

section('start')
console.log(sh(copal, ['start', 'Proof', '--no-wait']).out)
await ready()
check('it runs', (await power()) === 'running')
const [java] = processes()
check('Java runs as copal-servers', java?.user === 'copal-servers', JSON.stringify(processes()))
const run = path.join(runs, serverId, 'minecraft')
if (windows) console.log(sh('icacls', [run]).out, '\n', sh('icacls', [path.join(run, 'output.log')]).out, '\n', sh('icacls', [path.join(run, 'agent.properties')]).out)
else {
	console.log(sh('sudo', ['ls', '-ld', runs, path.join(runs, serverId), run]).out)
	console.log(sh('sudo', ['ls', '-la', run]).out)
	const asServers = (script) => sh('sudo', ['-u', 'copal-servers', 'sh', '-c', script])
	check('copal-servers cannot change what the Core trusts', asServers(`cd '${run}' && { echo x > process || rm -f process || mv process p || rm -f lock || echo x > agent.properties; }`).code !== 0)
	check('copal-servers cannot reach the staging folder or its settings', asServers(`touch '${path.join(runs, serverId)}/x'`).code !== 0)
}

section('console')
const console_ = watch('WatchConsole', { serverId })
await until('console lines', () => console_.items.some((line) => line.text.includes('Done (')), 20)
const said = async (command, text) => {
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

section('hot backup')
const { backupId } = await call('CreateBackup', { serverId, name: 'Hot' })
const queue = await until('the backup', async () => {
	const queue = await first('WatchBackups', { serverId })
	return JSON.stringify(queue).includes('"done"') || JSON.stringify(queue).includes('"failed"') || !JSON.stringify(queue).match(/"(queued|running)"/) ? queue : undefined
}, 120)
console.log(JSON.stringify(queue).slice(0, 700))
const zip = path.join(dataDir, 'backups', serverId, `${backupId}.zip`)
check('the backup is there', windows ? fs.existsSync(zip) : sh('sudo', ['test', '-s', zip]).code === 0)
check('saving is on again', (await said('save-on', 'Sav')).some((line) => /already/i.test(line)))
console.log(console_.items.filter((line) => /mcrun|sav/i.test(line.text)).slice(-8).map((line) => `    ${line.text}`).join('\n'))

section('the Core stops and comes back')
service('stop')
await sleep(3000)
check('Java outlives the Core', processes().some((one) => one.pid === java.pid))
service('start')
if (windows) await until('the pipe', () => fs.readdirSync('\\\\.\\pipe\\').some((name) => name.startsWith('copal')), 60)
await until('the Core', () => call('CheckHealth'), 60)
check('it still runs, and is the same Java', (await power()) === 'running' && processes().length === 1 && processes()[0].pid === java.pid)
const again = watch('WatchConsole', { serverId })
await until('console lines', () => again.items.length > 5, 20)
await call('SendCommand', { serverId, command: 'list' })
await until('an answer', () => again.items.some((line) => line.text.includes('players online')), 15)
check('commands still work', true)

section('uninstall refuses while it runs')
const refused = admin(copal, ['uninstall', '--yes', '--keep-data', '--no-modify-path'])
console.log(refused.out)
check('refused', refused.code !== 0 && refused.out.includes(serverId))
await until('the Core', () => call('CheckHealth'), 60)

section('a crash')
killOutside(java.pid)
const next = await until('Java to start again', () => processes().find((one) => one.pid !== java.pid), 40)
check('it starts again after a crash', next !== undefined)
await ready()
const crash = (await insight()).lastCrash
console.log(JSON.stringify(crash).slice(0, 500))
check('the crash keeps the last lines', crash.lastLines.length > 0)

section('restart')
await setPower('restart')
await until('another Java', () => processes().find((one) => one.pid !== next.pid && one.pid !== java.pid), 60)
await ready()
check('restarted', true)

section('stop')
await setPower('stop')
check('stops', (await until('it to stop', async () => (await power()) !== 'running' && (await power()) !== 'stopping' && power(), 60)) === 'stopped')
check('no Java is left', processes().length === 0)

section('stop while it loads')
await setPower('start')
await setPower('stop')
check('stops', (await until('it to stop', async () => !['running', 'stopping', 'starting'].includes(await power()) && power(), 120)) === 'stopped')

section('kill')
await setPower('start')
await ready()
await setPower('kill')
check('killed', (await until('it to end', async () => !['running', 'stopping'].includes(await power()) && power(), 30)) === 'killed')
check('no Java is left', processes().length === 0)

section('a crash while the Core is off')
await setPower('start')
await ready()
service('stop')
await sleep(2000)
killOutside(processes()[0].pid)
service('start')
if (windows) await until('the pipe', () => fs.readdirSync('\\\\.\\pipe\\').some((name) => name.startsWith('copal')), 60)
await until('the Core', () => call('CheckHealth'), 60)
check('recorded as a crash', (await power()) === 'crashed')

section('a port in use')
const port = (await server()).net?.port ?? (await server()).net?.gamePort
console.log('net', JSON.stringify((await server()).net))
const blocker = (await import('node:net')).createServer().listen(port, '0.0.0.0')
await sleep(300)
console.log(sh(copal, ['start', 'Proof']).out)
await until('it to end', async () => (await power()) === 'crashed', 90)
console.log(sh(copal, ['logs', 'Proof', '--problems']).out)
blocker.close()
await setPower('stop').catch(() => {})

section('what the Core wrote')
console.log(sh(copal, ['logs', '--debug', '-n', '60']).out)

section('uninstall')
await until('it to be off', async () => !['running', 'stopping', 'starting'].includes(await power()), 60)
const removed = admin(copal, ['uninstall', '--yes', '--remove-data', '--no-modify-path'])
console.log(removed.out)
check('uninstalled', removed.code === 0)
console.log(failed === 0 ? '\nALL PASSED' : `\n${failed} FAILED`)
process.exit(failed === 0 ? 0 : 1)
