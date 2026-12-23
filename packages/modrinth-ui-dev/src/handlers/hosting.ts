import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { type App, getOwner, getProject, getVersion, getVersions } from '../app.ts'
import { type Route, route } from '../backend.ts'
import { inside, listFiles, moveFile, writeFile } from '../files.ts'
import { USER } from './account.ts'

type Power = 'idle' | 'starting' | 'running' | 'stopping'
type Send = (event: object) => void
type Addon = { id: string; filename: string; disabled: boolean; [field: string]: unknown }
type AddonRequest = { project_id: string; version_id?: string }
type AddonFile = { filename: string }
type Person = { id: string; username: string; avatar_url?: string }
type Files = { items: ReadonlyArray<AddonFile> }

type Server = {
	readonly id: string
	name: string
	power: Power
	startedAt: number
	/** Fields of Modrinth's server answer that put its page in another state. */
	readonly state: { readonly flows?: { intro: boolean }; readonly [field: string]: unknown }
	addons: Array<Addon>
	backups: Array<{ id: string; name: string; created_at: string; [field: string]: unknown }>
	users: Array<{ user: Person; permissions: string; added_on: string }>
	properties: Record<string, string>
	readonly sockets: Set<Send>
	readonly syncs: Set<Send>
}

const GAME_VERSION = '1.21.1'
const GIB = 1024 ** 3
/** Every permission bit from SERVER_ADMIN up, as Modrinth's API sends an owner's. */
const OWNER_PERMISSIONS = Number(2n ** 64n - 2n ** 15n)

/** Everything the server printed, which its console starts with. */
const LOG = 'logs/latest.log'
const BOOT_LOG = [
	'[12:00:00] [ServerMain/INFO]: Starting minecraft server version 1.21.1',
	'[12:00:01] [Server thread/WARN]: A made-up warning, so the log has one to show',
	'[12:00:02] [Server thread/INFO]: Preparing level "world"',
	'[12:00:03] [Server thread/INFO]: Done (3.000s)! For help, type "help"',
]

const person = ({ id, username, avatar_url }: Person) => ({ id, username, avatar_url })

export type HostingHandlers = Awaited<ReturnType<typeof hostingHandlers>>

/** Modrinth Hosting: a few servers whose power, files, content, backups and users really change. */
export async function hostingHandlers(app: App) {
	const servers = new Map<string, Server>()
	const find = (id: string) => {
		const server = servers.get(id)
		if (!server) throw new Error(`There is no server ${id}`)
		return server
	}
	const root = (id: string) => NodePath.join(app.files, 'servers', find(id).id)
	const worldId = (server: Server) => `${server.id}-world`

	const add = (id: string, name: string, state: Server['state'] = {}) => {
		const server: Server = {
			id,
			name,
			power: 'idle',
			startedAt: 0,
			state,
			addons: [],
			backups: [],
			users: [
				{ user: person(USER), permissions: 'SERVER_ADMIN', added_on: '2026-01-01T12:00:00Z' },
			],
			properties: { motd: name, max_players: '20', difficulty: 'normal', gamemode: 'survival' },
			sockets: new Set(),
			syncs: new Set(),
		}
		servers.set(id, server)
		writeFile(root(id), 'server.properties', `motd=${name}\nmax-players=20\n`)
		writeFile(root(id), 'eula.txt', 'eula=true\n')
		writeFile(root(id), 'world/level.dat', '')
		writeFile(root(id), LOG, `${BOOT_LOG.join('\n')}\n`)
		return server
	}

	const toAddon = async ({ project_id: projectId, version_id: versionId }: AddonRequest) => {
		const project = await getProject(app, projectId)
		const version = versionId
			? await getVersion(app, versionId)
			: (await getVersions(app, project, GAME_VERSION, 'fabric'))[0]
		if (!version) throw new Error(`${project.title} has no version for ${GAME_VERSION}`)
		const file = version.files.find(({ primary }) => primary) ?? version.files[0]
		const owner = await getOwner(app, project)
		return {
			id: version.id,
			filename: file?.filename ?? `${project.slug}.jar`,
			filesize: file?.size ?? 0,
			btime: '2026-01-01T12:00:00Z',
			disabled: false,
			kind: project.project_type,
			status: 'installed',
			name: project.title,
			project_id: project.id,
			version: { id: version.id, name: version.version_number },
			owner: owner && {
				id: owner.id,
				name: owner.name,
				type: owner.type,
				icon_url: owner.avatar_url ?? null,
			},
			icon_url: project.icon_url ?? null,
		}
	}
	const install = async (id: string, requests: ReadonlyArray<AddonRequest>) => {
		const server = find(id)
		for (const addon of await Promise.all(requests.map(toAddon))) {
			server.addons = server.addons.filter((other) => other.project_id !== addon.project_id)
			server.addons.push(addon)
			writeFile(root(id), `mods/${addon.filename}`, '')
		}
	}
	const removeAddons = (id: string, files: ReadonlyArray<AddonFile>) => {
		const server = find(id)
		const names = new Set(files.map(({ filename }) => filename))
		server.addons = server.addons.filter(({ filename }) => !names.has(filename))
		for (const name of names) NodeFS.rmSync(inside(root(id), `mods/${name}`), { force: true })
	}
	const setDisabled = (id: string, files: ReadonlyArray<AddonFile>, disabled: boolean) => {
		const names = new Set(files.map(({ filename }) => filename))
		for (const addon of find(id).addons) if (names.has(addon.filename)) addon.disabled = disabled
	}

	const stateEvent = (server: Server) => ({
		event: 'state',
		power_variant: server.power,
		uptime: server.power === 'running' ? Math.floor((Date.now() - server.startedAt) / 1000) : 0,
	})
	const stats = (server: Server) => {
		const load = server.power === 'running' ? 1 + Math.sin(Date.now() / 10_000) / 4 : 0
		return {
			event: 'stats',
			cpu_percent: 30 * load,
			ram_usage_bytes: 2 * GIB * load,
			ram_total_bytes: 4 * GIB,
			storage_usage_bytes: 3 * GIB,
			storage_total_bytes: 32 * GIB,
		}
	}
	const broadcast = (server: Server, event: object) => {
		for (const send of server.sockets) send(event)
	}
	const print = (server: Server, message: string) => {
		const file = inside(root(server.id), LOG)
		NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
		NodeFS.appendFileSync(file, `${message}\n`)
		broadcast(server, { event: 'log', stream: 'stdout', message })
	}
	const setPower = (server: Server, power: Power) => {
		server.power = power
		broadcast(server, stateEvent(server))
	}
	const start = (server: Server) => {
		setPower(server, 'starting')
		setTimeout(() => {
			if (server.power !== 'starting') return
			server.startedAt = Date.now()
			writeFile(root(server.id), LOG, '')
			for (const line of BOOT_LOG) print(server, line)
			setPower(server, 'running')
		}, 1500)
	}
	const stop = (server: Server, then?: () => void) => {
		setPower(server, 'stopping')
		setTimeout(() => {
			if (server.power !== 'stopping') return
			print(server, '[12:10:00] [Server thread/INFO]: Stopping server')
			setPower(server, 'idle')
			then?.()
		}, 1000)
	}

	const toV0 = (server: Server) => ({
		server_id: server.id,
		name: server.name,
		owner_id: USER.id,
		net: { ip: '127.0.0.1', port: 25565, domain: server.id },
		game: 'Minecraft',
		backup_quota: 15,
		used_backup_quota: server.backups.length,
		status: 'available',
		loader: 'Fabric',
		loader_version: '0.16.9',
		mc_version: GAME_VERSION,
		sftp_username: 'ui-dev',
		sftp_password: 'ui-dev',
		sftp_host: 'sftp.example.com',
		datacenter: 'ui-dev',
		node: { token: 'ui-dev', instance: 'ui-dev' },
		current_user_permissions: OWNER_PERMISSIONS,
		...server.state,
	})
	const toV1 = (server: Server) => ({
		id: server.id,
		name: server.name,
		subdomain: server.id,
		specs: { cpu: 2, memory_mb: 4096, storage_mb: 32_768, swap_mb: 0 },
		sftp_username: 'ui-dev',
		sftp_password: 'ui-dev',
		location: {
			status: 'assigned',
			location_metadata: {
				region: 'ui-dev',
				hostname: 'ui-dev',
				url_host: `${app.origin}/__dev/kyros/${server.id}`,
				region_should_be_user_displayed: true,
			},
		},
		worlds: [
			{
				id: worldId(server),
				name: 'World',
				update_channel: 'release',
				created_at: '2026-01-01T12:00:00Z',
				is_active: true,
				download_method: { method_type: 'direct_node_download' },
				content: {
					modloader: 'fabric',
					modloader_version: '0.16.9',
					game_version: GAME_VERSION,
					java_version: 21,
				},
				readiness: { data_synchronized_fetched: true },
			},
		],
	})
	const backups = (id: string) => ({
		backups: find(id).backups,
		options: { split_automatic: 5, split_manual: 10, limit: 15, interval: 24 },
		manual_count: find(id).backups.length,
	})
	const createBackup = (id: string, name: string) => {
		const backup = { id: NodeCrypto.randomUUID(), name, created_at: new Date().toISOString() }
		find(id).backups.push({ ...backup, status: 'done', locked: false, automated: false })
		return { id: backup.id }
	}
	const removeBackups = (id: string, ids: ReadonlyArray<string>) => {
		const server = find(id)
		server.backups = server.backups.filter((backup) => !ids.includes(backup.id))
	}

	const world = '/v1/servers/:id/worlds/:world' as const
	const routes: ReadonlyArray<Route> = [
		route('GET archon /modrinth/v0/servers', () => ({
			servers: [...servers.values()].map(toV0),
			pagination: {
				current_page: 1,
				page_size: 100,
				total_pages: 1,
				total_items: servers.size,
			},
			users: { [USER.id]: { id: USER.id, username: USER.username } },
		})),
		route('GET archon /modrinth/v0/servers/:id', ({ id }) => toV0(find(id))),
		route('GET archon /v1/servers', () => [...servers.values()].map(toV1)),
		route('GET archon /v1/servers/:id', ({ id }) => toV1(find(id))),
		route('GET archon /modrinth/v0/servers/:id/fs', ({ id }) => ({
			url: `${app.origin}/__dev/kyros/${id}/modrinth/v0/fs`,
			token: 'ui-dev',
		})),
		route('GET archon /modrinth/v0/servers/:id/ws', ({ id }) => ({
			url: `${app.origin.replace('http', 'ws')}/__dev/socket/${id}`,
			token: 'ui-dev',
		})),
		route(
			'POST archon /modrinth/v0/servers/:id/power',
			({ id }, { body }: { body: { action: string } }) => {
				const server = find(id)
				if (body.action === 'Start') start(server)
				else if (body.action === 'Restart') stop(server, () => start(server))
				else stop(server)
			},
		),
		route(
			'POST archon /modrinth/v0/servers/:id/name',
			({ id }, { body }: { body: { name: string } }) => {
				find(id).name = body.name
			},
		),
		route('DELETE archon /v1/servers/:id/flows/intro', ({ id }) => {
			const { flows } = find(id).state
			if (flows) flows.intro = false
		}),
		route(`POST archon ${world}/onboard`, ({ id }) => {
			const { flows } = find(id).state
			if (flows) flows.intro = false
		}),
		route('GET archon /modrinth/v0/subdomains/:name/isavailable', () => ({ available: true })),
		route('GET archon /v1/regions', () => [
			{
				shortcode: 'ui-dev',
				country_code: 'US',
				display_name: 'Made-up region',
				lat: 40,
				lon: -75,
				zone: 'ui-dev',
			},
		]),

		route(`GET archon ${world}/addons`, ({ id }) => ({
			modloader: 'fabric',
			modloader_version: '0.16.9',
			game_version: GAME_VERSION,
			update_channel: 'release',
			addons: find(id).addons,
		})),
		route(`POST archon ${world}/addons`, ({ id }, { body }: { body: AddonRequest }) =>
			install(id, [body]),
		),
		route(
			`POST archon ${world}/addons/install-many`,
			({ id }, { body }: { body: ReadonlyArray<AddonRequest> }) => install(id, body),
		),
		route(`POST archon ${world}/addons/delete`, ({ id }, { body }: { body: AddonFile }) =>
			removeAddons(id, [body]),
		),
		route(`POST archon ${world}/addons/delete-many`, ({ id }, { body }: { body: Files }) =>
			removeAddons(id, body.items),
		),
		route(`POST archon ${world}/addons/disable`, ({ id }, { body }: { body: AddonFile }) =>
			setDisabled(id, [body], true),
		),
		route(`POST archon ${world}/addons/disable-many`, ({ id }, { body }: { body: Files }) =>
			setDisabled(id, body.items, true),
		),
		route(`POST archon ${world}/addons/enable`, ({ id }, { body }: { body: AddonFile }) =>
			setDisabled(id, [body], false),
		),
		route(`POST archon ${world}/addons/enable-many`, ({ id }, { body }: { body: Files }) =>
			setDisabled(id, body.items, false),
		),

		route(`GET archon ${world}/backups-queue/with-options`, ({ id }) => backups(id)),
		route(`GET archon ${world}/backups-queue`, ({ id }) => ({ backups: find(id).backups })),
		route(`POST archon ${world}/backups-queue`, ({ id }, { body }: { body: { name: string } }) =>
			createBackup(id, body.name),
		),
		route(`DELETE archon ${world}/backups-queue/:backup`, ({ id, backup }) =>
			removeBackups(id, [backup]),
		),
		route(
			`POST archon ${world}/backups-queue/delete-many`,
			({ id }, { body }: { body: { backup_ids: ReadonlyArray<string> } }) =>
				removeBackups(id, body.backup_ids),
		),

		route('GET archon /v1/servers/:id/users', ({ id }) => find(id).users),
		route(
			'POST archon /v1/servers/:id/users',
			async ({ id }, { body }: { body: { user_id: string } }) => {
				const user = person(await app.publicApi.modrinth<Person>(`/v2/user/${body.user_id}`))
				find(id).users.push({ user, permissions: 'BASE_READ', added_on: new Date().toISOString() })
			},
		),
		route('DELETE archon /v1/servers/:id/users/:user', ({ id, user }) => {
			const server = find(id)
			server.users = server.users.filter((entry) => entry.user.id !== user)
		}),
		route(`GET archon ${world}/properties`, ({ id }) => ({ known: find(id).properties })),
		route(
			`PATCH archon ${world}/properties`,
			({ id }, { body }: { body: { known?: Record<string, string> } }) => {
				Object.assign(find(id).properties, body.known)
				return { known: find(id).properties }
			},
		),
		route(`GET archon ${world}/options/startup`, () => ({
			java_version: 21,
			jre_vendor: 'temurin',
		})),

		route('GET kyros /modrinth/v0/fs/list', (_, { node, query }) => {
			const items = listFiles(root(node), query.get('path') ?? '/')
			const page = Number(query.get('page') ?? 1)
			const size = Number(query.get('page_size') ?? 100)
			return {
				items: items.slice((page - 1) * size, page * size),
				total: Math.ceil(items.length / size),
				current: page,
			}
		}),
		route('GET kyros /modrinth/v0/fs/download', (_, { node, query }) => {
			const file = inside(root(node), query.get('path') ?? '')
			if (!NodeFS.existsSync(file)) return Response.json({ error: 'not_found' }, { status: 404 })
			return new Response(NodeFS.readFileSync(file), {
				headers: { 'content-type': 'application/octet-stream' },
			})
		}),
		route('POST kyros /modrinth/v0/fs/create', (_, { node, query, bytes }) => {
			const path = query.get('path') ?? ''
			if (query.get('type') === 'directory') NodeFS.mkdirSync(inside(root(node), path))
			else writeFile(root(node), path, bytes)
		}),
		route('PUT kyros /modrinth/v0/fs/update', (_, { node, query, bytes }) =>
			writeFile(root(node), query.get('path') ?? '', bytes),
		),
		route(
			'POST kyros /modrinth/v0/fs/move',
			(_, { node, body }: { node: string; body: { source: string; destination: string } }) =>
				moveFile(root(node), body.source, body.destination),
		),
		route('DELETE kyros /modrinth/v0/fs/delete', (_, { node, query }) =>
			NodeFS.rmSync(inside(root(node), query.get('path') ?? ''), { recursive: true }),
		),
	]

	/** Speaks a server's console socket. Returns what to do with its messages and its end. */
	const openSocket = (id: string, send: Send) => {
		const server = find(id)
		let timer: ReturnType<typeof setInterval> | undefined
		return {
			receive: (message: { event: string; cmd?: string }) => {
				if (message.event === 'auth') {
					send({ event: 'auth-ok' })
					send({ event: 'install-progress', items: [] })
					send(stateEvent(server))
					send(stats(server))
					const file = inside(root(id), LOG)
					if (server.power === 'running' && NodeFS.existsSync(file)) {
						const log = NodeFS.readFileSync(file, 'utf8').trimEnd()
						for (const line of log.split('\n')) {
							send({ event: 'log', stream: 'stdout', message: line })
						}
					}
					server.sockets.add(send)
					clearInterval(timer)
					timer = setInterval(() => send(stats(server)), 2000)
				}
				if (message.event === 'command') print(server, `> ${message.cmd}`)
			},
			close: () => {
				clearInterval(timer)
				server.sockets.delete(send)
			},
		}
	}
	/** Follows a server's changes. Returns how to stop. */
	const openSync = (id: string, send: Send) => {
		const { syncs } = find(id)
		syncs.add(send)
		return () => syncs.delete(send)
	}
	/** After any write, has the app load everything about the server again. */
	const changed = (path: string) => {
		const id = /\/servers\/([^/]+)/.exec(path)?.[1]
		for (const send of servers.get(id ?? '')?.syncs ?? []) send({ type: 'protocol.reset' })
	}

	const running = add('running', 'Running server')
	running.power = 'running'
	running.startedAt = Date.now()
	createBackup('running', 'Before the update')
	await install(
		'running',
		(
			await Promise.all(
				['lithium', 'fabric-api', 'ferrite-core'].map((slug) => getProject(app, slug)),
			)
		).map(({ id }) => ({ project_id: id })),
	)
	add('new', 'New server', { flows: { intro: true } })
	add('suspended', 'Suspended server', {
		status: 'suspended',
		suspension_reason: 'paymentfailed',
	})
	return { routes, openSocket, openSync, changed }
}
