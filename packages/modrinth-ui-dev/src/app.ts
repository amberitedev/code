import type { PublicApi } from './public-api.ts'

/** What every handler works with. A server start makes a new one, so a restart is a clean slate. */
export type App = {
	readonly publicApi: PublicApi
	/** Modrinth's source for the version that is running. */
	readonly checkout: string
	/** A folder for the files behind instances and servers, emptied on every start. */
	readonly files: string
	/** Where the page is served, such as `http://localhost:1420`. */
	readonly origin: string
	/** Sends the page an app event, as Modrinth's Rust side does. */
	readonly emit: (type: string, payload: unknown) => void
}

export type Project = {
	readonly id: string
	readonly slug: string
	readonly title: string
	readonly project_type: string
	readonly icon_url?: string
	readonly loaders: ReadonlyArray<string>
	readonly gallery?: ReadonlyArray<{ readonly url: string }>
}

export type Version = {
	readonly id: string
	readonly project_id: string
	readonly name: string
	readonly version_number: string
	readonly date_published: string
	readonly game_versions: ReadonlyArray<string>
	readonly loaders: ReadonlyArray<string>
	readonly files: ReadonlyArray<{
		readonly filename: string
		readonly size: number
		readonly primary: boolean
	}>
	readonly dependencies: ReadonlyArray<{
		readonly project_id: string | null
		readonly version_id: string | null
		readonly dependency_type: string
	}>
}

const list = (values: ReadonlyArray<string>) => encodeURIComponent(JSON.stringify(values))

export const getProject = (app: App, id: string) =>
	app.publicApi.modrinth<Project>(`/v2/project/${id}`)

export const getVersion = (app: App, id: string) =>
	app.publicApi.modrinth<Version>(`/v2/version/${id}`)

/** A project's versions for one setup, newest first. */
export function getVersions(app: App, project: Project, gameVersion: string, loader: string) {
	// Packs and shaders name their own loaders, such as `minecraft` and `iris`.
	const loaders = project.loaders.includes(loader) ? `&loaders=${list([loader])}` : ''
	return app.publicApi.modrinth<ReadonlyArray<Version>>(
		`/v2/project/${project.id}/version?include_changelog=false&game_versions=${list([gameVersion])}${loaders}`,
	)
}

export async function getOwner(app: App, project: Project) {
	const members = await app.publicApi.modrinth<
		ReadonlyArray<{ role: string; user: { id: string; username: string; avatar_url?: string } }>
	>(`/v2/project/${project.id}/members`)
	const user = (members.find(({ role }) => role === 'Owner') ?? members[0])?.user
	return (
		user && { id: user.id, name: user.username, avatar_url: user.avatar_url, type: 'user' as const }
	)
}

export async function getMany<T>(app: App, path: string, ids: ReadonlyArray<string>) {
	return ids.length === 0
		? []
		: app.publicApi.modrinth<ReadonlyArray<T>>(`${path}?ids=${list(ids)}`)
}
