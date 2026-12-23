import { type App, getMany } from '../app.ts'
import type { Commands } from '../backend.ts'
import { USER } from './account.ts'

type Id = { id: string }
type Ids = { ids: ReadonlyArray<string> }

/** What Modrinth's Rust side reads from public APIs and keeps in its cache. */
export function publicHandlers(app: App) {
	const { modrinth } = app.publicApi
	const search = (version: string) => async (query: string) => ({
		search: query,
		result: await modrinth(`/${version}/search${query}`),
	})
	const isUser = (id: string) => id === USER.id || id === USER.username
	const getUsers = async (ids: ReadonlyArray<string>) => [
		...(ids.some(isUser) ? [USER] : []),
		...(await getMany(
			app,
			'/v2/users',
			ids.filter((id) => !isUser(id)),
		)),
	]
	const getTeams = (ids: ReadonlyArray<string>) =>
		getMany<ReadonlyArray<unknown>>(app, '/v3/teams', ids)
	const manifest = async (loader: string) => {
		// Each loader's manifest has a format version of its own, which only Rust knows.
		for (const format of ['v1', 'v0']) {
			const url = `https://launcher-meta.modrinth.com/${loader}/${format}/manifest.json`
			const response = await app.publicApi.get(url)
			if (response.ok) return response.json()
		}
		throw new Error(`Modrinth has no versions for the loader ${loader}`)
	}

	return {
		'plugin:cache|get_project': ({ id }: Id) => modrinth(`/v2/project/${id}`),
		'plugin:cache|get_project_many': ({ ids }: Ids) => getMany(app, '/v2/projects', ids),
		'plugin:cache|get_project_v3': ({ id }: Id) => modrinth(`/v3/project/${id}`),
		'plugin:cache|get_project_v3_many': ({ ids }: Ids) => getMany(app, '/v3/projects', ids),
		'plugin:cache|get_project_versions': ({ projectId }: { projectId: string }) =>
			modrinth(`/v2/project/${projectId}/version?include_changelog=false`),
		'plugin:cache|get_version': ({ id }: Id) => modrinth(`/v2/version/${id}`),
		'plugin:cache|get_version_many': ({ ids }: Ids) => getMany(app, '/v2/versions', ids),
		'plugin:cache|get_user': async ({ id }: Id) => (await getUsers([id]))[0] ?? null,
		'plugin:cache|get_user_many': ({ ids }: Ids) => getUsers(ids),
		'plugin:cache|get_team': async ({ id }: Id) => (await getTeams([id]))[0] ?? null,
		'plugin:cache|get_team_many': ({ ids }: Ids) => getTeams(ids),
		'plugin:cache|get_organization': ({ id }: Id) => modrinth(`/v3/organization/${id}`),
		'plugin:cache|get_organization_many': ({ ids }: Ids) => getMany(app, '/v3/organizations', ids),
		'plugin:cache|get_search_results': ({ id }: Id) => search('v2')(id),
		'plugin:cache|get_search_results_many': ({ ids }: Ids) => Promise.all(ids.map(search('v2'))),
		'plugin:cache|get_search_results_v3': ({ id }: Id) => search('v3')(id),
		'plugin:cache|get_search_results_v3_many': ({ ids }: Ids) => Promise.all(ids.map(search('v3'))),
		'plugin:tags|tags_get_categories': () => modrinth('/v2/tag/category'),
		'plugin:tags|tags_get_donation_platforms': () => modrinth('/v2/tag/donation_platform'),
		'plugin:tags|tags_get_game_versions': () => modrinth('/v2/tag/game_version'),
		'plugin:tags|tags_get_loaders': () => modrinth('/v2/tag/loader'),
		'plugin:tags|tags_get_report_types': () => modrinth('/v2/tag/report_type'),
		'plugin:metadata|metadata_get_game_versions': () => manifest('minecraft'),
		'plugin:metadata|metadata_get_loader_versions': ({ loader }: { loader: string }) =>
			manifest(loader),
	} satisfies Commands
}
