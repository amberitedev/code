import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodeFSP from 'node:fs/promises'
import * as NodePath from 'node:path'
import type { ModLoader } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'

import { type App, current, FixtureError, step } from '../src/context.ts'
import { engine } from '../src/engine.ts'
import type { Content } from './contents.ts'
import { type IconSymbol, instance, type Instance, listsContent } from './instance.ts'

interface Version {
	readonly id: string
	readonly project_id: string
	readonly game_versions: ReadonlyArray<string>
	readonly loaders: ReadonlyArray<string>
	readonly dependencies: ReadonlyArray<{ readonly version_id: string | null }>
	readonly files: ReadonlyArray<{
		readonly url: string
		readonly filename: string
		readonly primary: boolean
	}>
}

/**
 * An instance to look at, not to play: installing Forge or NeoForge takes minutes, so the loader is
 * only named until someone repairs it in the App. Its files are real, from a folder this machine
 * fills once. `modpack` is a Modrinth version id, whose name, icon and files it then has.
 */
export async function lookalike(
	owner: App,
	spec: { readonly loader: ModLoader; readonly loaderVersion: string } & (
		| {
				readonly name: string
				readonly gameVersion: string
				readonly icon: IconSymbol
				readonly content: Content
		  }
		| { readonly modpack: string }
	),
): Promise<Instance> {
	const { loader, loaderVersion } = spec
	if (!('modpack' in spec)) {
		const made = await base(owner, spec.name, spec.icon)
		await engine(owner, (rpc) =>
			rpc.EditInstance({
				id: made.id,
				update: { gameVersion: spec.gameVersion, loader, loaderVersion },
			}),
		)
		const off = Object.values(spec.content.off)
		await addFiles(made, await versions([...Object.values(spec.content.on), ...off]), off)
		return made
	}
	const pack = await modrinth<Version>(`version/${spec.modpack}`)
	const project = await modrinth<{ readonly title: string; readonly icon_url: string }>(
		`project/${pack.project_id}`,
	)
	const made = await base(owner, project.title)
	const image = await cached(project.icon_url, `${pack.project_id}-icon`)
	await engine(owner, (rpc) =>
		rpc.SetInstanceIcon({ instanceId: made.id, image: NodeFS.readFileSync(image) }),
	)
	await engine(owner, (rpc) =>
		rpc.EditInstance({
			id: made.id,
			update: {
				gameVersion: pack.game_versions[0]!,
				loader,
				loaderVersion,
				link: { _tag: 'ModrinthModpack', projectId: pack.project_id, versionId: pack.id },
			},
		}),
	)
	await addFiles(made, await versions(pack.dependencies.flatMap(({ version_id: id }) => id ?? [])))
	return made
}

/** Every lookalike starts as this, whose game files the other instances of a stack need anyway. */
function base(owner: App, name: string, icon?: IconSymbol): Promise<Instance> {
	return instance(owner, { name, gameVersion: '1.21.1', ...(icon && { icon }) })
}

async function addFiles(
	to: Instance,
	content: ReadonlyArray<Version>,
	off: ReadonlyArray<string> = [],
): Promise<void> {
	await step(`${to.owner.name} has ${content.length} files in "${to.name}"`, async () => {
		const place = async (version: Version) => {
			const { url, filename } = primaryFile(version)
			const folder = NodePath.join(to.dir, folderOf(version))
			await NodeFSP.mkdir(folder, { recursive: true })
			await NodeFSP.copyFile(
				await cached(url, version.id),
				NodePath.join(folder, off.includes(version.id) ? `${filename}.disabled` : filename),
				NodeFS.constants.COPYFILE_FICLONE,
			)
		}
		// The first time these are hundreds of downloads, of which one may drop.
		await Effect.runPromise(
			Effect.forEach(
				content,
				(version) =>
					Effect.tryPromise({
						try: () => place(version),
						catch: (error) =>
							new FixtureError({
								message: `The file of Modrinth version ${version.id} failed: ${String(error)}`,
							}),
					}).pipe(Effect.retry({ times: 2 })),
				{ concurrency: 12, discard: true },
			),
		)
		await listsContent(to.owner, to.id, content.length)
		await engine(to.owner, (rpc) => rpc.RefreshContentUpdates({ instanceId: to.id }))
	})
}

function folderOf({ loaders }: Version): string {
	if (loaders.includes('minecraft')) return 'resourcepacks'
	return loaders.includes('iris') || loaders.includes('optifine') ? 'shaderpacks' : 'mods'
}

function primaryFile({ id, files }: Version) {
	const file = files.find(({ primary }) => primary) ?? files[0]
	if (!file) throw new FixtureError({ message: `The Modrinth version ${id} has no file.` })
	return file
}

async function versions(ids: ReadonlyArray<string>): Promise<ReadonlyArray<Version>> {
	const found = await modrinth<ReadonlyArray<Version>>(
		`versions?ids=${encodeURIComponent(JSON.stringify(ids))}`,
	)
	const missing = ids.filter((id) => !found.some((version) => version.id === id))
	if (missing.length > 0)
		throw new FixtureError({
			message: `Modrinth has no version ${missing.join(', ')}. Pin another in the fixture.`,
		})
	return found
}

async function modrinth<T>(path: string): Promise<T> {
	const response = await fetch(`https://api.modrinth.com/v2/${path}`)
	if (!response.ok)
		throw new FixtureError({ message: `Modrinth answered ${response.status} for ${path}.` })
	return (await response.json()) as T
}

/** Where this machine keeps the file at `url`, downloaded the first time any checkout asks. */
async function cached(url: string, name: string): Promise<string> {
	const folder = NodePath.join(current().primary, 'target', 'dev-shared', 'fixtures', 'content')
	const file = NodePath.join(folder, name)
	if (NodeFS.existsSync(file)) return file
	const response = await fetch(url)
	if (!response.ok)
		throw new FixtureError({ message: `Modrinth answered ${response.status} for ${url}.` })
	await NodeFSP.mkdir(folder, { recursive: true })
	// Written beside its place and moved in, so a checkout applying at the same time never reads half.
	const part = NodePath.join(folder, `.${NodeCrypto.randomUUID()}`)
	await NodeFSP.writeFile(part, new Uint8Array(await response.arrayBuffer()))
	try {
		await NodeFSP.rename(part, file)
	} catch (error) {
		// Another checkout put the same file there first and is reading it.
		await NodeFSP.rm(part, { force: true })
		if (!NodeFS.existsSync(file)) throw error
	}
	return file
}
