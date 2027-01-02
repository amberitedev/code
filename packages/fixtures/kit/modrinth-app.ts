// Read-only cloning from a local ModrinthApp installation into a dev App so fixtures start with
// real account details and real instances without ever modifying ModrinthApp's files.

import * as NodeFS from 'node:fs'
import * as NodeFSP from 'node:fs/promises'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'
import * as NodeSqlite from 'node:sqlite'

import { type App, state, step } from '../src/context.ts'
import { sql } from '../src/rows.ts'

export interface ModrinthAppAccount {
	readonly dir: string
	readonly uuid: string
	readonly username: string
	readonly amberiteName: string
}

function defaultModrinthAppDir(): string | undefined {
	if (process.env.MODRINTH_APP_DIR) return process.env.MODRINTH_APP_DIR
	if (process.platform === 'win32') {
		return process.env.APPDATA ? NodePath.join(process.env.APPDATA, 'ModrinthApp') : undefined
	}
	if (process.platform === 'darwin') {
		return NodePath.join(NodeOS.homedir(), 'Library', 'Application Support', 'ModrinthApp')
	}
	return NodePath.join(NodeOS.homedir(), '.local', 'share', 'ModrinthApp')
}

/** Reads the active Minecraft account from a local ModrinthApp install, strictly read-only. */
export function modrinthAppAccount(dir = defaultModrinthAppDir()): ModrinthAppAccount | undefined {
	if (!dir) return undefined
	const dbPath = NodePath.join(dir, 'app.db')
	if (!NodeFS.existsSync(dbPath)) return undefined
	const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true })
	try {
		const row = db
			.prepare('SELECT uuid, username FROM minecraft_users ORDER BY active DESC LIMIT 1')
			.get() as { uuid?: unknown; username?: unknown } | undefined
		if (typeof row?.uuid !== 'string' || typeof row.username !== 'string') return undefined
		const amberiteName = row.username.toLowerCase()
		if (!/^[a-z][a-z0-9_]{1,30}$/.test(amberiteName) || amberiteName === 'cores') return undefined
		return { dir, uuid: row.uuid, username: row.username, amberiteName }
	} catch {
		return undefined
	} finally {
		db.close()
	}
}

/**
 * Replaces the dev account's generated Minecraft UUID with the real Mojang UUID and adds the
 * matching dev-token Minecraft user to `app`, so the account is linked and shows its real head.
 */
export async function linkRealMinecraft(
	app: App,
	account: Pick<ModrinthAppAccount, 'uuid' | 'username'>,
): Promise<void> {
	await sql('backend', 'UPDATE users SET main_minecraft = ? WHERE id = ?', [
		account.uuid,
		app.account.id,
	])
	await sql('backend', 'UPDATE minecraft_accounts SET id = ?, name = ? WHERE user_id = ?', [
		account.uuid,
		account.username,
		app.account.id,
	])
	await sql(
		app,
		`INSERT OR REPLACE INTO minecraft_users (uuid, active, username, access_token, refresh_token, expires)
		VALUES (?, 1, ?, ?, 'dev:refresh-token', ?)`,
		[
			account.uuid,
			account.username,
			`dev:${account.uuid}:${account.username}`,
			Date.UTC(2100, 0) / 1000,
		],
	)
}

function folderBytes(dir: string): number {
	if (!NodeFS.existsSync(dir)) return 0
	let bytes = 0
	for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
		const full = NodePath.join(dir, entry.name)
		if (entry.isDirectory()) bytes += folderBytes(full)
		else {
			try {
				bytes += NodeFS.statSync(full).size
			} catch {
				// Skip files removed concurrently by the real launcher.
			}
		}
	}
	return bytes
}

interface Candidate {
	readonly id: string
	readonly path: string
	readonly name: string
	readonly loader: string
	readonly played: number
	readonly lastPlayed: number
}

function pickInstances(
	db: NodeSqlite.DatabaseSync,
	dir: string,
	options: {
		readonly paths?: ReadonlyArray<string>
		readonly count: number
		readonly maxMb: number
	},
): ReadonlyArray<Candidate> {
	const rows = db
		.prepare(
			`SELECT i.id, i.path, i.name, COALESCE(c.loader, 'vanilla') AS loader,
				(COALESCE(i.submitted_time_played, 0) + COALESCE(i.recent_time_played, 0)) AS played,
				COALESCE(i.last_played, 0) AS last_played
			FROM instances i
			LEFT JOIN instance_content_sets c ON c.id = i.applied_content_set_id
			ORDER BY played DESC, last_played DESC`,
		)
		.all() as Array<{
		id: string
		path: string
		name: string
		loader: string
		played: number
		last_played: number
	}>

	const available = rows
		.filter((row) => NodeFS.existsSync(NodePath.join(dir, 'profiles', row.path)))
		.map((row) => ({
			id: row.id,
			path: row.path,
			name: row.name,
			loader: row.loader,
			played: Number(row.played),
			lastPlayed: Number(row.last_played),
		}))

	if (options.paths) {
		const wanted = new Set(options.paths)
		return available.filter((row) => wanted.has(row.path))
	}

	const maxBytes = options.maxMb * 1024 * 1024
	const sized = available.filter(
		(row) => folderBytes(NodePath.join(dir, 'profiles', row.path)) <= maxBytes,
	)
	const modded = sized.filter((row) => row.loader !== 'vanilla')
	const ordered = [...modded, ...sized.filter((row) => row.loader === 'vanilla')]
	const picked: Array<Candidate> = []
	const seenLoaders = new Set<string>()
	for (const row of ordered) {
		if (picked.length >= options.count) break
		if (seenLoaders.has(row.loader)) continue
		seenLoaders.add(row.loader)
		picked.push(row)
	}
	for (const row of ordered) {
		if (picked.length >= options.count) break
		if (picked.some((existing) => existing.id === row.id)) continue
		picked.push(row)
	}
	return picked
}

async function resolveIconPath(
	app: App,
	rawIconPath: string | null,
	hasIconConfig: boolean,
	modrinthProjectId: string | null,
): Promise<string | null> {
	if (rawIconPath && /^https?:\/\//.test(rawIconPath)) return rawIconPath
	if (rawIconPath && NodeFS.existsSync(rawIconPath)) {
		const destDir = NodePath.join(app.dir, 'caches', 'icons')
		await NodeFSP.mkdir(destDir, { recursive: true })
		const dest = NodePath.join(destDir, NodePath.basename(rawIconPath))
		await NodeFSP.copyFile(rawIconPath, dest)
		return dest
	}
	if (!hasIconConfig && modrinthProjectId) {
		try {
			const response = await fetch(`https://api.modrinth.com/v2/project/${modrinthProjectId}`, {
				signal: AbortSignal.timeout(5_000),
			})
			if (response.ok) {
				const project = (await response.json()) as { icon_url?: unknown }
				if (typeof project.icon_url === 'string') return project.icon_url
			}
		} catch {
			// Offline fallback: leave icon null.
		}
	}
	return null
}

function copyMatchingRows(
	source: NodeSqlite.DatabaseSync,
	target: NodeSqlite.DatabaseSync,
	table: string,
	whereColumn: string,
	value: string,
	overrides: Readonly<Record<string, NodeSqlite.SQLInputValue>> = {},
): void {
	const targetCols = new Set(
		(target.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(
			(col) => col.name,
		),
	)
	const sourceCols = (
		source.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>
	).map((col) => col.name)
	const shared = sourceCols.filter((col) => targetCols.has(col))
	const extra = Object.keys(overrides).filter((col) => targetCols.has(col) && !shared.includes(col))
	const cols = [...shared, ...extra]
	if (cols.length === 0) return

	const rows = source
		.prepare(
			`SELECT ${shared.map((col) => `"${col}"`).join(', ')} FROM "${table}" WHERE "${whereColumn}" = ?`,
		)
		.all(value) as Array<Record<string, NodeSqlite.SQLInputValue>>
	if (rows.length === 0) return

	const insert = target.prepare(
		`INSERT OR REPLACE INTO "${table}" (${cols.map((col) => `"${col}"`).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
	)
	for (const row of rows) {
		insert.run(...cols.map((col) => (col in overrides ? overrides[col]! : (row[col] ?? null))))
	}
}

/**
 * Clones real instances from a local ModrinthApp folder into `app` (strictly read-only on the
 * source). Copies profile folders, icons, and instance database rows, then marks `app` for restart.
 */
export async function cloneModrinthInstances(
	app: App,
	dir: string,
	options?: {
		readonly paths?: ReadonlyArray<string>
		readonly count?: number
		readonly maxMb?: number
	},
): Promise<ReadonlyArray<string>> {
	const dbPath = NodePath.join(dir, 'app.db')
	if (!NodeFS.existsSync(dbPath)) return []
	const source = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true })
	try {
		const picked = pickInstances(source, dir, {
			paths: options?.paths,
			count: options?.count ?? 3,
			maxMb: options?.maxMb ?? 1_000,
		})
		if (picked.length === 0) return []

		return await step(
			`clone ${picked.map((entry) => `"${entry.name}"`).join(', ')} from ModrinthApp`,
			async () => {
				const icons = new Map<string, string | null>()
				await Promise.all(
					picked.map(async (entry) => {
						const srcDir = NodePath.join(dir, 'profiles', entry.path)
						const destDir = NodePath.join(app.dir, 'profiles', entry.path)
						await NodeFSP.mkdir(NodePath.dirname(destDir), { recursive: true })
						await NodeFSP.cp(srcDir, destDir, { recursive: true, force: true })

						const inst = source
							.prepare('SELECT icon_path FROM instances WHERE id = ?')
							.get(entry.id) as { icon_path?: string | null } | undefined
						const link = source
							.prepare('SELECT modrinth_project_id FROM instance_links WHERE instance_id = ?')
							.get(entry.id) as { modrinth_project_id?: string | null } | undefined
						const iconConfig = source
							.prepare('SELECT 1 FROM instance_icon_configs WHERE instance_id = ?')
							.get(entry.id)
						icons.set(
							entry.id,
							await resolveIconPath(
								app,
								inst?.icon_path ?? null,
								iconConfig !== undefined,
								link?.modrinth_project_id ?? null,
							),
						)
					}),
				)

				const target = new NodeSqlite.DatabaseSync(NodePath.join(app.dir, 'app.db'))
				try {
					target.exec('PRAGMA busy_timeout = 5000')
					target.exec('PRAGMA foreign_keys = ON')
					target.exec('BEGIN')
					for (const entry of picked) {
						copyMatchingRows(source, target, 'instances', 'id', entry.id, {
							kind: 'client',
							install_stage: 'installed',
							icon_path: icons.get(entry.id) ?? null,
						})
						copyMatchingRows(source, target, 'instance_content_sets', 'instance_id', entry.id)
						copyMatchingRows(source, target, 'instance_links', 'instance_id', entry.id, {
							shared_instance_id: null,
							shared_instance_role: null,
							shared_instance_manager_id: null,
							shared_instance_linked_user_id: null,
							shared_instance_server_manager_name: null,
							shared_instance_server_manager_icon_url: null,
						})
						copyMatchingRows(source, target, 'instance_files', 'instance_id', entry.id)
						copyMatchingRows(source, target, 'instance_content_entries', 'instance_id', entry.id)
						copyMatchingRows(source, target, 'instance_launch_overrides', 'instance_id', entry.id)
						copyMatchingRows(source, target, 'instance_icon_configs', 'instance_id', entry.id)
					}
					target.exec('COMMIT')
				} catch (error) {
					target.exec('ROLLBACK')
					throw error
				} finally {
					target.close()
				}

				state.dirty.add(`app:${app.index}`)
				return picked.map((entry) => entry.name)
			},
		)
	} finally {
		source.close()
	}
}
