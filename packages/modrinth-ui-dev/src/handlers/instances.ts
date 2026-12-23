import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import {
	type App,
	getMany,
	getOwner,
	getProject,
	getVersion,
	getVersions,
	type Project,
	type Version,
} from '../app.ts'
import type { Commands } from '../backend.ts'
import { inside, listFiles, moveFile, writeFile } from '../files.ts'
import { sharingHandlers } from './sharing.ts'

type Content = {
	id: string
	project_type: string
	file_name: string
	file_path: string
	enabled: boolean
	locked: boolean
	has_update: boolean
	update_version_id: string | null
	project: Pick<Project, 'id' | 'slug' | 'title' | 'icon_url'>
	version: { id: string; version_number: string; file_name: string; date_published: string }
	[field: string]: unknown
}

type Instance = {
	id: string
	path: string
	name: string
	game_version: string
	loader: string
	group_ids: ReadonlyArray<string>
	[field: string]: unknown
}

type Entry = {
	instance: Instance
	content: Array<Content>
	pack?: { project: Project; version: Version; content: ReadonlyArray<Content> }
}

type Setup = {
	name: string
	gameVersion: string
	loader: string
	loaderVersion?: string | null
	iconPath?: string | null
}
type PackLocation = { type: string; version_id?: string; path?: string }
type OfInstance = { instanceId: string }
type OfContent = OfInstance & { projectPath: string }
type OfFile = OfInstance & { path: string }

const FOLDERS: Record<string, string> = {
	mod: 'mods',
	resourcepack: 'resourcepacks',
	shader: 'shaderpacks',
	datapack: 'datapacks',
}

const LOG = `[12:00:00] [main/INFO]: Loading Minecraft
[12:00:01] [main/WARN]: Reference map could not be read
[12:00:02] [Render thread/INFO]: Setting user: UiDev
[12:00:03] [Render thread/ERROR]: A made-up error, so the log has one to show
[12:00:04] [Render thread/INFO]: Created: 1024x512x4 minecraft:textures/atlas/blocks.png-atlas
`

const TABS = { files: true, worlds: true, screenshots: true }

const primaryFile = (version: Version) =>
	version.files.find((file) => file.primary) ?? version.files[0]

export async function instanceHandlers(app: App) {
	const entries = new Map<string, Entry>()
	const running = new Map<string, { uuid: string; instance_id: string; start_time: string }>()
	let groups: Array<{ id: string; name: string }> = []

	const find = (id: string) => {
		const entry = entries.get(id)
		if (!entry) throw new Error(`There is no instance ${id}`)
		return entry
	}
	const folder = (id: string) => NodePath.join(app.files, 'instances', find(id).instance.path)
	const changed = (id: string, event: string, detail: object = {}) =>
		app.emit('instance', { instance_id: id, event, ...detail })
	/** The app waits for this one by the first project it names. */
	const installed = (id: string, projectIds: ReadonlyArray<string>) =>
		changed(id, 'content_install_finished', { project_ids: projectIds })

	const toContent = async (project: Project, version: Version, latest = version) => {
		const file = primaryFile(version)
		const name = file?.filename ?? `${project.slug}.jar`
		return {
			id: version.id,
			project_type: project.project_type,
			file_name: name,
			file_path: `${FOLDERS[project.project_type] ?? 'mods'}/${name}`,
			size: file?.size,
			date_added: version.date_published,
			project: {
				id: project.id,
				slug: project.slug,
				title: project.title,
				icon_url: project.icon_url,
			},
			version: {
				id: version.id,
				version_number: version.version_number,
				file_name: name,
				date_published: version.date_published,
			},
			owner: await getOwner(app, project),
			enabled: true,
			locked: false,
			has_update: latest.id !== version.id,
			update_version_id: latest.id === version.id ? null : latest.id,
		} satisfies Content
	}

	const addContent = async (id: string, version: Version, latest?: Version) => {
		const { content } = find(id)
		const item = await toContent(await getProject(app, version.project_id), version, latest)
		const existing = content.findIndex(({ project }) => project.id === item.project.id)
		if (existing === -1) content.push(item)
		else content[existing] = item
		writeFile(folder(id), item.file_path, '')
		return item.file_path
	}

	const create = (setup: Setup, id: string = NodeCrypto.randomUUID()) => {
		const instance = {
			id,
			path: setup.name.replace(/[^\w .-]/g, '_'),
			install_stage: 'installed',
			name: setup.name,
			icon_path: setup.iconPath ?? undefined,
			game_version: setup.gameVersion,
			loader: setup.loader,
			loader_version: setup.loaderVersion ?? undefined,
			group_ids: [],
			update_channel: 'release',
			visible_tabs: TABS,
			created: '2026-01-01T12:00:00Z',
			modified: '2026-01-01T12:00:00Z',
		}
		entries.set(id, { instance, content: [] })
		writeFile(folder(id), 'options.txt', 'version:3953\nfov:0.0\n')
		writeFile(folder(id), 'logs/latest.log', LOG)
		return instance
	}

	const setPack = async (id: string, version: Version) => {
		const entry = find(id)
		const project = await getProject(app, version.project_id)
		const versions = await getMany<Version>(
			app,
			'/v2/versions',
			version.dependencies.flatMap(({ version_id: dependency }) => dependency ?? []),
		)
		const projects = await getMany<Project>(app, '/v2/projects', [
			...new Set(versions.map((dependency) => dependency.project_id)),
		])
		const content = versions.flatMap((dependency) => {
			const owner = projects.find((candidate) => candidate.id === dependency.project_id)
			return owner ? [toContent(owner, dependency)] : []
		})
		entry.pack = { project, version, content: await Promise.all(content) }
		entry.instance.link = {
			type: 'modrinth_modpack',
			project_id: project.id,
			version_id: version.id,
		}
	}

	const createFromPack = async (version: Version, id?: string) => {
		const project = await getProject(app, version.project_id)
		const instance = create(
			{
				name: project.title,
				gameVersion: version.game_versions[0] ?? '',
				loader: version.loaders.find((loader) => loader !== 'mrpack') ?? 'vanilla',
				iconPath: project.icon_url ?? null,
			},
			id,
		)
		await setPack(instance.id, version)
		return instance
	}

	/** Installs finish at once here: the job goes straight to its last state. */
	const jobs = new Map<string, unknown>()
	const finished = (kind: string, id: string, target = 'existing_instance') => {
		const { instance } = find(id)
		const now = new Date().toISOString()
		const job = {
			job_id: NodeCrypto.randomUUID(),
			instance_id: id,
			kind,
			status: 'succeeded',
			target: { type: target, instance_id: id },
			phase: 'finalizing',
			display: { title: instance.name, icon: instance.icon_path ?? null },
			created: now,
			modified: now,
			finished: now,
		}
		jobs.set(job.job_id, job)
		changed(id, target === 'new_instance' ? 'created' : 'synced')
		installed(id, [])
		app.emit('install_job', job)
		return job
	}

	const packVersion = async ({ type, version_id: id }: PackLocation) => {
		if (type !== 'fromVersionId' || !id) throw new Error('Only packs from Modrinth install here')
		return getVersion(app, id)
	}

	const worlds = (id: string) => [
		...listFiles(folder(id), 'saves').map(({ name }) => ({
			type: 'singleplayer',
			name,
			path: name,
			last_played: '2026-01-02T12:00:00Z',
			display_status: 'normal',
			game_mode: 'survival',
		})),
		{
			type: 'server',
			name: 'A public server',
			address: 'mc.example.com',
			index: 0,
			display_status: 'normal',
			pack_status: 'prompt',
		},
	]
	const screenshots = (id: string) =>
		listFiles(folder(id), 'screenshots').map((file) => ({
			id: `${id}/${file.name}`,
			instance_id: id,
			instance_name: find(id).instance.name,
			file_name: file.name,
			created_at: new Date(file.created * 1000).toISOString(),
			modified_at: file.modified,
			path: NodePath.join(folder(id), file.path),
			url: `${app.origin}/__dev/file?path=${encodeURIComponent(NodePath.join(folder(id), file.path))}`,
		}))
	const logs = (id: string) =>
		listFiles(folder(id), 'logs').map(({ name, modified }) => ({
			log_type: 'InfoLog',
			filename: name,
			age: modified,
			output: NodeFS.readFileSync(inside(folder(id), `logs/${name}`), 'utf8'),
		}))

	const stop = (uuid: string) => {
		const process = running.get(uuid)
		running.delete(uuid)
		if (!process) return
		app.emit('process', {
			instance_id: process.instance_id,
			uuid,
			event: 'finished',
			message: 'Exited',
		})
	}
	const start = (id: string) => {
		const process = {
			uuid: NodeCrypto.randomUUID(),
			instance_id: id,
			instance_path: find(id).instance.path,
			instance_name: find(id).instance.name,
			start_time: new Date().toISOString(),
		}
		running.set(process.uuid, process)
		app.emit('process', {
			instance_id: id,
			uuid: process.uuid,
			event: 'launched',
			message: 'Launched',
		})
		for (const message of LOG.trimEnd().split('\n')) {
			app.emit('log', { instance_id: id, type: 'legacy', message })
		}
		return process
	}

	const install = async (id: string, projectId: string, versionId?: string | null) => {
		const { instance } = find(id)
		const project = await getProject(app, projectId)
		const version = versionId
			? await getVersion(app, versionId)
			: (await getVersions(app, project, instance.game_version, instance.loader))[0]
		if (!version) throw new Error(`${project.title} has no version for ${instance.name}`)
		await addContent(id, version)
		const required = version.dependencies.flatMap((dependency) =>
			dependency.dependency_type === 'required' ? (dependency.project_id ?? []) : [],
		)
		const dependencies: Array<{ project_id: string; version_id: string }> = []
		for (const dependency of await getMany<Project>(app, '/v2/projects', required)) {
			const [match] = await getVersions(app, dependency, instance.game_version, instance.loader)
			if (!match) continue
			await addContent(id, match)
			dependencies.push({ project_id: dependency.id, version_id: match.id })
		}
		installed(id, [project.id, ...dependencies.map((dependency) => dependency.project_id)])
		return { primary: { project_id: project.id, version_id: version.id }, dependencies }
	}
	const switchVersion = async (id: string, path: string, versionId?: string) => {
		const { content } = find(id)
		const index = content.findIndex((item) => item.file_path === path)
		const next = versionId ?? content[index]?.update_version_id
		if (index === -1 || !next) return path
		NodeFS.rmSync(inside(folder(id), path), { force: true })
		const newPath = await addContent(id, await getVersion(app, next))
		changed(id, 'synced')
		return newPath
	}

	const saveIcon = (bytes: ReadonlyArray<number>) => {
		const path = `icons/${NodeCrypto.randomUUID()}`
		writeFile(app.files, path, Uint8Array.from(bytes))
		return NodePath.join(app.files, path)
	}

	const sharing = sharingHandlers((id, attachment) => {
		find(id).instance.shared_instance = attachment
		changed(id, 'edited')
	})

	const commands = {
		...sharing.commands,
		'plugin:instance|instance_list': () => [...entries.values()].map(({ instance }) => instance),
		'plugin:instance|instance_get': ({ instanceId }: OfInstance) =>
			entries.get(instanceId)?.instance ?? null,
		'plugin:instance|instance_get_many': ({
			instanceIds,
		}: {
			instanceIds: ReadonlyArray<string>
		}) => instanceIds.flatMap((id) => entries.get(id)?.instance ?? []),
		'plugin:instance|instance_get_full_path': ({ instanceId }: OfInstance) => folder(instanceId),
		'plugin:instance|instance_edit': (args: OfInstance & { editInstance: Partial<Instance> }) => {
			Object.assign(find(args.instanceId).instance, args.editInstance)
			changed(args.instanceId, 'edited')
		},
		'plugin:instance|instance_edit_icon': (args: OfInstance & { iconPath: string | null }) => {
			find(args.instanceId).instance.icon_path = args.iconPath ?? undefined
			changed(args.instanceId, 'edited')
		},
		'plugin:instance|instance_cache_icon': (args: { iconBytes: ReadonlyArray<number> }) =>
			saveIcon(args.iconBytes),
		// Only the symbol: Modrinth draws the background behind it in Rust.
		'plugin:instance|instance_cache_generated_icon': (args: {
			symbolBytes: ReadonlyArray<number>
		}) => saveIcon(args.symbolBytes),
		'plugin:instance|instance_edit_generated_icon': (
			args: OfInstance & { symbolBytes: ReadonlyArray<number> },
		) => {
			const path = saveIcon(args.symbolBytes)
			find(args.instanceId).instance.icon_path = path
			changed(args.instanceId, 'edited')
			return path
		},
		'plugin:instance|instance_remove': ({ instanceId }: OfInstance) => {
			NodeFS.rmSync(folder(instanceId), { recursive: true, force: true })
			entries.delete(instanceId)
			changed(instanceId, 'removed')
		},
		'plugin:instance|instance_run': ({ instanceId }: OfInstance) => start(instanceId),
		'plugin:instance|instance_kill': ({ instanceId }: OfInstance) => {
			for (const process of running.values()) {
				if (process.instance_id === instanceId) stop(process.uuid)
			}
		},
		'plugin:process|process_get_all': () => [...running.values()],
		'plugin:process|process_get_by_instance_id': ({ instanceId }: OfInstance) =>
			[...running.values()].filter((process) => process.instance_id === instanceId),
		'plugin:process|process_kill': ({ uuid }: { uuid: string }) => stop(uuid),

		'plugin:instance|instance_get_content_items': ({ instanceId }: OfInstance) =>
			find(instanceId).content,
		'plugin:instance|instance_get_linked_modpack_content': ({ instanceId }: OfInstance) =>
			find(instanceId).pack?.content ?? [],
		'plugin:instance|instance_get_linked_modpack_content_counts': ({ instanceId }: OfInstance) => {
			const types = (find(instanceId).pack?.content ?? []).map((item) => item.project_type)
			const count = (type: string) => types.filter((other) => other === type).length
			return {
				mod: count('mod'),
				datapack: count('datapack'),
				resourcepack: count('resourcepack'),
				shaderpack: count('shader'),
			}
		},
		'plugin:instance|instance_get_linked_modpack_info': async ({ instanceId }: OfInstance) => {
			const { pack } = find(instanceId)
			if (!pack) return null
			const { project, version } = pack
			return { project, version, owner: await getOwner(app, project), has_update: false }
		},
		'plugin:instance|instance_get_installed_project_ids': ({ instanceId }: OfInstance) =>
			find(instanceId).content.map(({ project }) => project.id),
		'plugin:instance|instance_check_installed': (args: OfInstance & { projectId: string }) =>
			find(args.instanceId).content.some(({ project }) => project.id === args.projectId),
		'plugin:instance|instance_get_install_candidates': (args: {
			projectId: string
			targets: ReadonlyArray<{ game_version: string; loader: string }>
		}) =>
			[...entries.values()].map(({ instance, content }) => ({
				id: instance.id,
				name: instance.name,
				icon_path: instance.icon_path,
				game_version: instance.game_version,
				loader: instance.loader,
				update_channel: 'release',
				installed: content.some(({ project }) => project.id === args.projectId),
				compatible: args.targets.some(
					(target) =>
						target.game_version === instance.game_version &&
						(target.loader === instance.loader ||
							!['fabric', 'forge', 'neoforge', 'quilt'].includes(target.loader)),
				),
			})),
		'plugin:instance|instance_add_project_from_version': async (
			args: OfInstance & { versionId: string },
		) => {
			const version = await getVersion(app, args.versionId)
			const path = await addContent(args.instanceId, version)
			installed(args.instanceId, [version.project_id])
			return path
		},
		'plugin:instance|instance_install_project_with_dependencies': (
			args: OfInstance & { request: { project_id: string; version_id?: string | null } },
		) => install(args.instanceId, args.request.project_id, args.request.version_id),
		'plugin:instance|instance_switch_project_version_with_dependencies': (
			args: OfContent & { versionId: string },
		) => switchVersion(args.instanceId, args.projectPath, args.versionId),
		'plugin:instance|instance_update_project': ({ instanceId, projectPath }: OfContent) =>
			switchVersion(instanceId, projectPath),
		'plugin:install|install_bulk_update_content': async (
			args: OfInstance & { updates: ReadonlyArray<{ project_path: string; version_id: string }> },
		) => {
			for (const update of args.updates) {
				await switchVersion(args.instanceId, update.project_path, update.version_id)
			}
			return finished('bulk_update_content', args.instanceId)
		},
		'plugin:instance|instance_toggle_disable_project': (
			args: OfContent & { desiredEnabled?: boolean },
		) => {
			const item = find(args.instanceId).content.find(
				(entry) => entry.file_path === args.projectPath,
			)
			if (!item) return args.projectPath
			const bare = item.file_path.replace(/\.disabled$/, '')
			item.enabled = args.desiredEnabled ?? !item.enabled
			item.file_path = item.enabled ? bare : `${bare}.disabled`
			if (item.file_path !== args.projectPath) {
				moveFile(folder(args.instanceId), args.projectPath, item.file_path)
			}
			return item.file_path
		},
		'plugin:instance|instance_set_project_locked': (args: OfContent & { locked: boolean }) => {
			const item = find(args.instanceId).content.find(
				(entry) => entry.file_path === args.projectPath,
			)
			if (item) item.locked = args.locked
		},
		'plugin:instance|instance_remove_project': ({ instanceId, projectPath }: OfContent) => {
			const entry = find(instanceId)
			entry.content = entry.content.filter((item) => item.file_path !== projectPath)
			NodeFS.rmSync(inside(folder(instanceId), projectPath), { force: true })
			changed(instanceId, 'synced')
		},

		'plugin:install|install_create_instance': ({ request }: { request: Setup }) =>
			finished('create_instance', create(request).id, 'new_instance'),
		'plugin:install|install_get_modpack_preview': async (args: { location: PackLocation }) => {
			const version = await packVersion(args.location)
			const project = await getProject(app, version.project_id)
			return {
				name: project.title,
				gameVersion: version.game_versions[0],
				modloader: version.loaders.find((loader) => loader !== 'mrpack'),
				iconUrl: project.icon_url ?? null,
			}
		},
		'plugin:install|install_create_modpack_instance': async (args: { location: PackLocation }) =>
			finished(
				'create_modpack_instance',
				(await createFromPack(await packVersion(args.location))).id,
				'new_instance',
			),
		'plugin:install|install_pack_to_existing_instance': async (
			args: OfInstance & { location: PackLocation },
		) => {
			await setPack(args.instanceId, await packVersion(args.location))
			return finished('install_pack_to_existing_instance', args.instanceId)
		},
		'plugin:instance|instance_update_managed_modrinth_version': async (
			args: OfInstance & { versionId: string },
		) => {
			await setPack(args.instanceId, await getVersion(app, args.versionId))
			return finished('install_pack_to_existing_instance', args.instanceId)
		},
		'plugin:instance|instance_repair_managed_modrinth': ({ instanceId }: OfInstance) =>
			finished('install_existing_instance', instanceId),
		'plugin:install|install_existing_instance': ({ instanceId }: OfInstance) =>
			finished('install_existing_instance', instanceId),
		'plugin:install|install_duplicate_instance': (args: {
			request: { sourceInstanceId: string; name?: string | null }
		}) => {
			const source = find(args.request.sourceInstanceId)
			const copy = structuredClone(source)
			const id = NodeCrypto.randomUUID()
			const name = args.request.name ?? `${source.instance.name} (copy)`
			copy.instance = { ...copy.instance, id, name, path: id }
			entries.set(id, copy)
			NodeFS.cpSync(folder(source.instance.id), folder(id), { recursive: true })
			return finished('duplicate_instance', id, 'new_instance')
		},
		'plugin:install|install_job_list': () => [...jobs.values()],
		'plugin:install|install_job_get': ({ jobId }: { jobId: string }) => jobs.get(jobId),
		'plugin:install|install_job_dismiss': ({ jobId }: { jobId: string }) => {
			jobs.delete(jobId)
		},

		'plugin:instance|instance_list_groups': () => groups,
		'plugin:instance|instance_create_group': ({ name }: { name: string }) => {
			const group = { id: NodeCrypto.randomUUID(), name }
			groups.push(group)
			return group
		},
		'plugin:instance|instance_rename_group': (args: { id: string; newName: string }) => {
			const group = groups.find(({ id }) => id === args.id)
			if (!group) throw new Error(`There is no group ${args.id}`)
			group.name = args.newName
			return group
		},
		'plugin:instance|instance_delete_group': (args: { id: string }) => {
			groups = groups.filter(({ id }) => id !== args.id)
		},
		'plugin:instance|instance_set_group_memberships': (args: {
			updates: ReadonlyArray<{ instance_id: string; group_ids: ReadonlyArray<string> }>
		}) => {
			for (const update of args.updates) {
				find(update.instance_id).instance.group_ids = update.group_ids
				changed(update.instance_id, 'edited')
			}
		},

		'plugin:worlds|get_instance_worlds': ({ instanceId }: OfInstance) => worlds(instanceId),
		'plugin:worlds|get_recent_worlds': ({ limit }: { limit: number }) =>
			[...entries.keys()]
				.flatMap((id) => worlds(id).map((world) => ({ ...world, instance_id: id })))
				.filter(({ type }) => type === 'singleplayer')
				.slice(0, limit),
		'plugin:instance|instance_list_screenshots': ({ instanceId }: OfInstance) =>
			screenshots(instanceId),
		'plugin:instance|instance_list_all_screenshots': () => [...entries.keys()].flatMap(screenshots),
		'plugin:instance|instance_list_synced_screenshots': () =>
			[...entries.keys()].flatMap(screenshots),
		'plugin:instance|instance_delete_screenshots': (args: {
			keys: ReadonlyArray<{ instance_id: string; file_name: string }>
		}) => {
			for (const key of args.keys) {
				NodeFS.rmSync(inside(folder(key.instance_id), `screenshots/${key.file_name}`))
			}
		},
		'plugin:logs|logs_get_logs': ({ instanceId }: OfInstance) => logs(instanceId),
		'plugin:logs|logs_get_output_by_filename': (args: OfInstance & { filename: string }) =>
			logs(args.instanceId).find(({ filename }) => filename === args.filename)?.output,
		'plugin:logs|logs_delete_logs_by_filename': (args: OfInstance & { filename: string }) =>
			NodeFS.rmSync(inside(folder(args.instanceId), `logs/${args.filename}`)),
		'plugin:logs|logs_get_live_log_buffer': ({ instanceId }: OfInstance) =>
			[...running.values()].some((process) => process.instance_id === instanceId) ? LOG : '',

		'plugin:files|file_list': ({ instanceId, path }: OfFile) => listFiles(folder(instanceId), path),
		'plugin:files|file_read': ({ instanceId, path }: OfFile) => [
			...NodeFS.readFileSync(inside(folder(instanceId), path)),
		],
		'plugin:files|file_write': (args: OfFile & { bytes: ReadonlyArray<number> }) =>
			writeFile(folder(args.instanceId), args.path, Uint8Array.from(args.bytes)),
		'plugin:files|file_create_directory': ({ instanceId, path }: OfFile) => {
			NodeFS.mkdirSync(inside(folder(instanceId), path), { recursive: true })
		},
		'plugin:files|file_rename': (args: OfInstance & { source: string; destination: string }) =>
			moveFile(folder(args.instanceId), args.source, args.destination),
		'plugin:files|file_delete': ({ instanceId, path }: OfFile) =>
			NodeFS.rmSync(inside(folder(instanceId), path), { recursive: true }),
	} satisfies Commands

	/** The instances every start begins with, made from real projects under ids that never change. */
	const seed = async () => {
		create({ name: 'Plain vanilla', gameVersion: '1.21.1', loader: 'vanilla' }, 'vanilla')
		create({ name: 'Cozy survival', gameVersion: '1.21.1', loader: 'fabric' }, 'survival')
		const slugs = [
			'sodium',
			'lithium',
			'iris',
			'modmenu',
			'faithful-32x',
			'complementary-reimagined',
		]
		const found = await Promise.all(
			slugs.map(async (slug) => {
				const project = await getProject(app, slug)
				return { project, versions: await getVersions(app, project, '1.21.1', 'fabric') }
			}),
		)
		for (const { project, versions } of found) {
			const [latest] = versions
			// Sodium starts one version behind, so there is an update to look at.
			const version = project.slug === 'sodium' ? (versions[1] ?? latest) : latest
			if (version) await addContent('survival', version, latest)
		}
		NodeFS.mkdirSync(inside(folder('survival'), 'saves/New World'), { recursive: true })
		const images = found.flatMap(({ project }) => project.gallery ?? []).slice(0, 4)
		await Promise.all(
			images.map(async ({ url }, index) => {
				const bytes = new Uint8Array(await (await app.publicApi.get(url)).arrayBuffer())
				writeFile(folder('survival'), `screenshots/2026-01-0${index + 1}_12.00.00.png`, bytes)
			}),
		)
		const pack = await getProject(app, 'fabulously-optimized')
		const [version] = await getVersions(app, pack, '1.21.1', 'fabric')
		if (version) await createFromPack(version, 'modpack')
	}
	await seed()
	return { commands, routes: sharing.routes }
}
