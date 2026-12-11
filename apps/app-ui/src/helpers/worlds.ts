import { desktop, launch, library } from '@amberite/contracts/app'
import {
	type DesyncServerMode,
	type DisplayStatus,
	type InstancePayload,
	type ProtocolVersion,
	type ServerPackStatus,
	type ServerSource,
	type ServerStatus,
	type SingleplayerGameMode,
	worlds as worldRoutes,
	type WorldType,
} from '@amberite/contracts/engine'
import { Local, type LocalShape } from '@amberite/client-runtime/local'
import { autoToHTML } from '@sfirew/minecraft-motd-parser'
import { Clock, Effect } from 'effect'

import { get_full_path } from './instance.ts'

export type {
	DesyncServerMode,
	DisplayStatus,
	ProtocolVersion,
	ServerPackStatus,
	ServerStatus,
	WorldType,
}

type BaseWorld = {
	name: string
	last_played?: string
	icon?: string
	display_status: DisplayStatus
	type: WorldType
}

export type SingleplayerWorld = BaseWorld & {
	type: 'singleplayer'
	path: string
	game_mode: SingleplayerGameMode
	hardcore: boolean
	locked: boolean
}

export type ServerWorld = BaseWorld & {
	type: 'server'
	index: number
	server_id?: string
	source?: ServerSource
	address: string
	pack_status: ServerPackStatus
	project_id?: string
	content_kind?: string
}

export type World = SingleplayerWorld | ServerWorld

export type WorldWithInstance = {
	instance_id: string
} & World

export const desync_server = (instanceId: string, serverId: string, mode: DesyncServerMode) =>
	Local.use((local) =>
		local.call(worldRoutes.DesyncInstanceServer, {
			params: { id: instanceId },
			body: { server_id: serverId, mode },
		}),
	)

export type ServerData = {
	refreshing: boolean
	lastSuccessfulRefresh?: number
	status?: ServerStatus
	// https://minecraft.wiki/w/Text_component_format
	rawMotd?: ServerStatus['description']
	renderedMotd?: string
}

/** A singleplayer world's icon arrives as a path; a server's is a `data:` URL. */
const withIconUrl = <W extends World>(local: LocalShape, world: W): W =>
	world.type === 'singleplayer' && world.icon
		? { ...world, icon: local.fileUrl(world.icon) }
		: world

export const get_recent_worlds = (limit: number, displayStatuses?: ReadonlyArray<DisplayStatus>) =>
	Local.use((local) =>
		local
			.call(library.listRecentWorlds, {
				query: {
					limit,
					display_statuses: displayStatuses ? JSON.stringify(displayStatuses) : null,
				},
			})
			.pipe(
				Effect.map((worlds) => worlds.map((world): WorldWithInstance => withIconUrl(local, world))),
			),
	)

export const get_instance_worlds = (instanceId: string) =>
	Local.use((local) =>
		local
			.call(library.listInstanceWorlds, { params: { id: instanceId } })
			.pipe(Effect.map((worlds) => worlds.map((world): World => withIconUrl(local, world)))),
	)

const get_singleplayer_world = (instance: string, world: string) =>
	Local.use((local) =>
		local
			.call(worldRoutes.GetSingleplayerWorld, { params: { id: instance, world } })
			.pipe(
				Effect.flatMap((found) =>
					found.type === 'singleplayer'
						? Effect.succeed(withIconUrl(local, found))
						: Effect.die(new Error(`${world} is not a singleplayer world`)),
				),
			),
	)

export const set_world_display_status = (
	instance: string,
	worldType: WorldType,
	worldId: string,
	displayStatus: DisplayStatus,
) =>
	Local.use((local) =>
		local.call(worldRoutes.SetWorldDisplayStatus, {
			params: { id: instance },
			body: { world_type: worldType, world_id: worldId, display_status: displayStatus },
		}),
	)

export const rename_world = (instance: string, world: string, newName: string) =>
	Local.use((local) =>
		local.call(worldRoutes.RenameWorld, {
			params: { id: instance, world },
			body: { name: newName },
		}),
	)

export const reset_world_icon = (instance: string, world: string) =>
	Local.use((local) => local.call(worldRoutes.ResetWorldIcon, { params: { id: instance, world } }))

export const delete_world = (instance: string, world: string) =>
	Local.use((local) => local.call(worldRoutes.DeleteWorld, { params: { id: instance, world } }))

/** Adds a server to the instance's list. Succeeds with its index. */
export const add_server_to_instance = (
	instanceId: string,
	name: string,
	address: string,
	packStatus: ServerPackStatus,
	projectId?: string,
	contentKind?: string,
) =>
	Local.use((local) =>
		local.call(worldRoutes.AddInstanceServer, {
			params: { id: instanceId },
			body: {
				name,
				address,
				pack_status: packStatus,
				project_id: projectId ?? null,
				content_kind: contentKind ?? null,
			},
		}),
	)

export const edit_server_in_instance = (
	instanceId: string,
	index: number,
	name: string,
	address: string,
	packStatus: ServerPackStatus,
) =>
	Local.use((local) =>
		local.call(worldRoutes.EditInstanceServer, {
			params: { id: instanceId, index },
			body: { name, address, pack_status: packStatus },
		}),
	)

export const remove_server_from_instance = (instanceId: string, index: number) =>
	Local.use((local) =>
		local.call(worldRoutes.RemoveInstanceServer, { params: { id: instanceId, index } }),
	)

export const get_instance_protocol_version = (instanceId: string) =>
	Local.use((local) =>
		local.call(worldRoutes.GetInstanceProtocolVersion, { params: { id: instanceId } }),
	)

export const get_server_status = (
	address: string,
	protocolVersion: ProtocolVersion | null = null,
) =>
	Local.use((local) =>
		local.call(worldRoutes.GetServerStatus, {
			query: {
				address,
				protocol_version: protocolVersion?.version ?? null,
				legacy: protocolVersion?.legacy ?? false,
			},
		}),
	)

export const start_join_singleplayer_world = (instanceId: string, world: string) =>
	Local.use((local) =>
		local.call(launch.joinSingleplayerWorld, { body: { instance_id: instanceId, world } }),
	)

export const start_join_server = (instanceId: string, address: string) =>
	Local.use((local) =>
		local.call(launch.joinServer, { body: { instance_id: instanceId, address } }),
	)

export const showWorldInFolder = (instanceId: string, worldPath: string) =>
	Effect.flatMap(get_full_path(instanceId), (fullPath) =>
		// PORT: helpers/utils.js `openPath` (A1), which makes this call.
		Local.use((local) =>
			local.call(desktop.openPath, { body: { path: fullPath + '/saves/' + worldPath } }),
		),
	)

export function getWorldIdentifier(world: World) {
	return world.type === 'singleplayer' ? world.path : world.address
}

/** Most recently played first; never played last. The old one sorted in place. */
export function sortWorlds<W extends World>(worlds: ReadonlyArray<W>): Array<W> {
	return worlds.toSorted((a, b) => {
		if (!a.last_played) {
			return 1
		}
		if (!b.last_played) {
			return -1
		}
		return Date.parse(b.last_played) - Date.parse(a.last_played)
	})
}

function isServerWorld(world: World): world is ServerWorld {
	return world.type === 'server'
}

const MINECRAFT_FORMATTING_CODE = /§[0-9A-FK-ORX]/gi

function stripMinecraftFormatting(text: string): string {
	return text.replace(MINECRAFT_FORMATTING_CODE, '').replace(/§/g, '')
}

export function getWorldDisplayName(world: World): string {
	const name = stripMinecraftFormatting(world.name).trim()
	if (name) {
		return name
	}
	if (world.type === 'server') {
		return world.address
	}
	return world.path
}

export function worldNameMatchesQuery(name: string, query: string): boolean {
	const normalizedQuery = query.trim().toLocaleLowerCase()
	if (!normalizedQuery) return true
	return (
		name.toLocaleLowerCase().includes(normalizedQuery) ||
		stripMinecraftFormatting(name).toLocaleLowerCase().includes(normalizedQuery)
	)
}

const DEFAULT_MINECRAFT_SERVER_PORT = 25565

function parseServerPort(port: string): number | null {
	const parsed = Number.parseInt(port, 10)
	return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : null
}

function parseServerHost(address: string): string {
	const trimmedAddress = address.trim()
	if (!trimmedAddress) return ''

	if (trimmedAddress.startsWith('[')) {
		const closingBracket = trimmedAddress.indexOf(']')
		if (closingBracket > 0) {
			return trimmedAddress.slice(1, closingBracket).trim().toLowerCase()
		}
	}

	const firstColon = trimmedAddress.indexOf(':')
	const lastColon = trimmedAddress.lastIndexOf(':')

	if (firstColon !== -1 && firstColon === lastColon) {
		return trimmedAddress.slice(0, firstColon).trim().toLowerCase()
	}

	return trimmedAddress.toLowerCase()
}

/**
 * Normalization converts addresses to a canonical form (lowercase-host:port, default port 25565)
 */
export function normalizeServerAddress(address: string): string {
	const trimmedAddress = address.trim()
	const host = parseServerHost(trimmedAddress)
	if (!host) return ''
	let port = DEFAULT_MINECRAFT_SERVER_PORT

	// ipv6 address
	if (trimmedAddress.startsWith('[')) {
		const closingBracket = trimmedAddress.indexOf(']')
		if (closingBracket > 0) {
			const suffix = trimmedAddress.slice(closingBracket + 1)
			if (suffix.startsWith(':')) {
				const parsedPort = parseServerPort(suffix.slice(1))
				if (parsedPort != null) {
					port = parsedPort
				}
			}
		}

		// ipv4 address or hostname
	} else {
		const firstColon = trimmedAddress.indexOf(':')
		const lastColon = trimmedAddress.lastIndexOf(':')
		if (firstColon !== -1 && firstColon === lastColon) {
			const parsedPort = parseServerPort(trimmedAddress.slice(firstColon + 1))
			if (parsedPort != null) {
				port = parsedPort
			}
		}
	}

	return `${host}:${port}`
}

export function resolveManagedServerWorld(
	worlds: ReadonlyArray<World>,
	managedName: string | null | undefined,
	managedAddress: string | null | undefined,
): ServerWorld | null {
	if (!managedName || !managedAddress) return null

	const normalizedManagedAddress = normalizeServerAddress(managedAddress)
	if (!normalizedManagedAddress) return null

	const servers = worlds.filter(isServerWorld).toSorted((a, b) => a.index - b.index)

	const exactMatch = servers.find(
		(server) =>
			server.name === managedName &&
			normalizeServerAddress(server.address) === normalizedManagedAddress,
	)
	if (exactMatch) return exactMatch

	return (
		servers.find((server) => normalizeServerAddress(server.address) === normalizedManagedAddress) ??
		null
	)
}

export function getServerAddress(javaServer?: { address?: string | null } | null) {
	if (!javaServer) return null
	return javaServer.address ?? null
}

/** Adds the managed server to the instance's list when it is missing. Never fails: it logs. */
export const ensureManagedServerWorldExists = (
	instanceId: string,
	serverName: string | null,
	serverAddress: string | null,
) =>
	!instanceId || !serverName || !serverAddress
		? Effect.void
		: Local.use((local) =>
				local.call(worldRoutes.EnsureManagedInstanceServer, {
					params: { id: instanceId },
					body: { name: serverName, address: serverAddress },
				}),
			).pipe(
				Effect.catch((err) =>
					Effect.sync(() => console.error('Failed to ensure managed server world exists:', err)),
				),
			)

/**
 * Pings `address`, and again as a legacy server when that fails. Succeeds with the server's next
 * data: its status and MOTD, or none when both pings failed. It never fails. The old one wrote into
 * `serverData` and skipped the write when a newer refresh had finished: the caller keeps the data
 * with the later `lastSuccessfulRefresh`.
 */
export const refreshServerData = (
	serverData: ServerData,
	protocolVersion: ProtocolVersion | null,
	address: string,
): Effect.Effect<ServerData, never, Local> =>
	get_server_status(address, protocolVersion).pipe(
		Effect.flatMap((status) =>
			Effect.map(Clock.currentTimeMillis, (now): ServerData => ({
				refreshing: false,
				lastSuccessfulRefresh: now,
				status,
				...(status.description && {
					rawMotd: status.description,
					renderedMotd: autoToHTML(status.description),
				}),
			})),
		),
		Effect.catch((err) =>
			Effect.suspend(() => {
				console.error(`Refreshing addr ${address}`, protocolVersion, err)
				if (!protocolVersion?.legacy) {
					return refreshServerData(serverData, { version: 74, legacy: true }, address)
				}
				const { lastSuccessfulRefresh } = serverData
				return Effect.succeed<ServerData>({
					refreshing: false,
					...(lastSuccessfulRefresh !== undefined && { lastSuccessfulRefresh }),
				})
			}),
		),
	)

/** `serverData` with each server of `worlds` refreshing, as the old `refreshServers` set it first. */
export function markServersRefreshing(
	worlds: ReadonlyArray<World>,
	serverData: Readonly<Record<string, ServerData>>,
): Record<string, ServerData> {
	const next = { ...serverData }
	for (const server of worlds.filter(isServerWorld)) {
		next[server.address] = { ...next[server.address], refreshing: true }
	}
	return next
}

/**
 * Pings each server of `worlds` once per address. Succeeds with `serverData` marked as
 * `markServersRefreshing` marks it and each pinged address's next data. With `ping` false it only
 * marks them.
 */
export const refreshServers = (
	worlds: ReadonlyArray<World>,
	serverData: Readonly<Record<string, ServerData>>,
	protocolVersion: ProtocolVersion | null,
	ping = true,
) => {
	const marked = markServersRefreshing(worlds, serverData)
	if (!ping) return Effect.succeed(marked)
	const addresses = [...new Set(worlds.filter(isServerWorld).map((server) => server.address))]
	return Effect.forEach(
		addresses,
		(address) =>
			Effect.map(
				refreshServerData(marked[address] ?? { refreshing: true }, protocolVersion, address),
				(data) => [address, data] as const,
			),
		{ concurrency: 'unbounded' },
	).pipe(Effect.map((pinged) => ({ ...marked, ...Object.fromEntries(pinged) })))
}

/** `worlds` with the singleplayer world at `worldPath` read again, or added, then sorted. */
export const refreshWorld = (worlds: ReadonlyArray<World>, instanceId: string, worldPath: string) =>
	Effect.map(get_singleplayer_world(instanceId, worldPath), (newWorld) => {
		const index = worlds.findIndex((w) => w.type === 'singleplayer' && w.path === worldPath)
		if (index === -1) console.info(`Adding new world at path: ${worldPath}.`)
		return sortWorlds(index !== -1 ? worlds.with(index, newWorld) : [...worlds, newWorld])
	})

/** `worlds` after an instance event: a world it updated, or a server it joined. */
export const handleDefaultInstanceUpdateEvent = (
	worlds: ReadonlyArray<World>,
	instanceId: string,
	e: InstanceEvent,
) => {
	if (e.event === 'world_updated') return refreshWorld(worlds, instanceId, e.world)

	if (e.event === 'server_joined') {
		const world = worlds.find(
			(w) =>
				w.type === 'server' &&
				(w.address === `${e.host}:${e.port}` || (e.port == 25565 && w.address == e.host)),
		)
		if (world) {
			return Effect.succeed(
				sortWorlds(worlds.map((w) => (w === world ? { ...w, last_played: e.timestamp } : w))),
			)
		}
		console.error(`Could not find world for server join event: ${e.host}:${e.port}`)
	}
	return Effect.succeed([...worlds])
}

/** The instance's worlds, sorted. Never fails: it logs and succeeds with none. */
export const refreshWorlds = (instanceId: string) =>
	get_instance_worlds(instanceId).pipe(
		Effect.map(sortWorlds),
		Effect.catch((err) =>
			Effect.sync((): Array<World> => {
				console.error(`Error refreshing worlds for instance: ${instanceId}`, err)
				return []
			}),
		),
	)

/** The Minecraft versions, newest first, as the version picker lists them. */
type GameVersions = ReadonlyArray<{ readonly version: string }>

export function hasServerQuickPlaySupport(gameVersions: GameVersions, currentVersion: string) {
	if (!gameVersions.length) {
		return true
	}

	const versionIndex = gameVersions.findIndex((v) => v.version === currentVersion)
	const targetIndex = gameVersions.findIndex((v) => v.version === 'a1.0.5_01')

	return versionIndex === -1 || targetIndex === -1 || versionIndex <= targetIndex
}

export function hasWorldQuickPlaySupport(gameVersions: GameVersions, currentVersion: string) {
	if (!gameVersions.length) {
		return false
	}

	const versionIndex = gameVersions.findIndex((v) => v.version === currentVersion)
	const targetIndex = gameVersions.findIndex((v) => v.version === '23w14a')

	return versionIndex !== -1 && targetIndex !== -1 && versionIndex <= targetIndex
}

export type InstanceEvent = InstancePayload
