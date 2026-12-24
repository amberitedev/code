import { expect, it } from '@effect/vitest'

import {
	clausesOf,
	DEPENDS_ON,
	formatDependencyOption,
	inForce,
	linkedDependency,
	LINKED,
	parseDependencyOption,
	providedBy,
	serverClausesOf,
	serverEnvironmentClauses,
	settle,
} from './BrowseFilters.ts'

it('picked options become Modrinth v3 clauses: alternatives within a section, all sections required', () => {
	expect(
		clausesOf([
			{ type: 'game_version', option: '1.21.1' },
			{ type: 'game_version', option: '1.21' },
			{ type: 'loader', option: 'fabric' },
			{ type: 'category:categories', option: 'magic' },
			{ type: 'category:categories', option: 'food' },
			{ type: 'environment', option: 'client' },
			{ type: 'license', option: 'open_source' },
			{ type: 'license', option: 'sources-jar' },
		]),
	).toEqual([
		'game_versions IN [`1.21.1`, `1.21`]',
		'categories = `fabric`',
		'categories = `magic`',
		'categories = `food`',
		'environment IN [`client_only`, `client_only_server_optional`, `client_or_server_prefers_both`, `client_or_server`]',
		'open_source = true',
		'file_types = `sources-jar`',
	])
})

it('server filters name their own fields, and Online means the last ping answered', () => {
	expect(
		serverClausesOf([
			{ type: 'server_status', option: 'online' },
			{ type: 'server_content_type', option: 'modpack' },
			{ type: 'server_category_minecraft_server_features', option: 'bosses' },
			{ type: 'server_category_minecraft_server_features', option: 'pokemon' },
			{ type: 'server_region', option: 'us', negative: true },
			{ type: 'advanced', option: 'archived', negative: true },
		]),
	).toEqual([
		'minecraft_java_server.ping.data EXISTS',
		'minecraft_java_server.content.kind = `modpack`',
		'categories IN [`bosses`, `pokemon`]',
		'minecraft_server.region NOT IN [`us`]',
		'disclosure_types NOT IN [`archived`]',
	])
})

it('excluded options leave their matches out, and the categories a link names land in their sections', () => {
	expect(
		clausesOf([
			{ type: 'category:categories', option: 'magic', negative: true },
			{ type: 'loader', option: 'forge', negative: true },
			{ type: 'advanced', option: 'ai_content_code', negative: true },
			{ type: 'advanced', option: 'plugin', negative: true },
		]),
	).toEqual([
		'categories NOT IN [`magic`, `forge`]',
		'disclosure_types NOT IN [`ai_content_code`]',
		'all_project_types NOT IN [`plugin`]',
	])
	const tags = {
		categories: [
			{ name: 'magic', projectType: 'mod', header: 'categories' },
			{ name: 'cursed', projectType: 'mod', header: 'categories' },
		],
		loaders: [{ name: 'fabric', supportedProjectTypes: ['mod'] }],
	} as unknown as Parameters<typeof settle>[2]
	expect(
		settle(
			[
				{ type: LINKED, option: 'categories:magic' },
				{ type: LINKED, option: 'categories!=fabric' },
				{ type: LINKED, option: 'categories:unknown' },
			],
			'mod',
			tags,
		),
	).toEqual([
		{ type: 'category:categories', option: 'magic' },
		{ type: 'loader', option: 'fabric', negative: true },
	])
})

it('a dependency pick matches the kinds ticked, and a modpack matches what it includes', () => {
	const option = formatDependencyOption('abc', ['required', 'optional'])
	expect(parseDependencyOption(option)).toEqual({
		projectId: 'abc',
		types: ['required', 'optional'],
	})
	expect(parseDependencyOption('abc')).toEqual({ projectId: 'abc', types: ['required'] })
	expect(clausesOf([{ type: DEPENDS_ON, option }], 'mod')).toEqual([
		'(required_dependency_project_ids = `abc` OR optional_dependency_project_ids = `abc`)',
	])
	expect(clausesOf([{ type: DEPENDS_ON, option: 'abc', negative: true }], 'modpack')).toEqual([
		'compatible_dependency_project_ids != `abc`',
	])
})

it("a link's dep value picks a project the way the old App read it", () => {
	expect(linkedDependency('abc')).toEqual({ type: DEPENDS_ON, option: 'abc' })
	expect(linkedDependency('required,optional:abc')).toEqual({
		type: DEPENDS_ON,
		option: 'required,optional:abc',
	})
	expect(linkedDependency('required!=abc')).toEqual({
		type: DEPENDS_ON,
		option: 'required:abc',
		negative: true,
	})
})

it('picking additional files as a whole stands for each kind the project type has', () => {
	expect(clausesOf([{ type: 'license', option: 'additional_files' }], 'datapack')).toEqual([
		'file_types IN [`required-resource-pack`, `optional-resource-pack`, `signature`]',
	])
})

it('an instance fixes what fits it: the version for all but shaders, and what its server needs', () => {
	const fabric = { gameVersion: '1.21.1', loader: 'fabric' }
	const version = { type: 'game_version', option: '1.21.1' }
	const loader = { type: 'loader', option: 'fabric' }
	expect(providedBy('mod', fabric)).toEqual([version, loader])
	expect(providedBy('mod', { ...fabric, playsServer: true })).toEqual([
		version,
		loader,
		{ type: 'environment', option: 'client' },
	])
	expect(providedBy('plugin', { ...fabric, loader: 'paper' })).toEqual([
		version,
		{ type: 'loader', option: 'paper' },
	])
	expect(providedBy('resourcepack', fabric)).toEqual([version])
	expect(providedBy('shader', fabric)).toEqual([])
	expect(providedBy('shader', { gameVersion: '1.21.1', loader: 'vanilla' })).toEqual([
		{ type: 'loader', option: 'vanilla' },
	])
	expect(providedBy('mod', undefined)).toEqual([])
})

it('a locked section searches by the instance, and an unlocked one by its picks', () => {
	const provided = providedBy('mod', { gameVersion: '1.21.1', loader: 'fabric' })
	const picks = [{ type: 'loader', option: 'forge' }]
	expect(inForce(picks, provided, [])).toEqual(provided)
	expect(inForce(picks, provided, ['loader'])).toEqual([provided[0], ...picks])
})

it('a search for a server leaves out only what is singleplayer, unless it is asked where it runs', () => {
	const locked = [{ type: 'environment', option: 'server' }]
	const all = ['environment NOT IN [`singleplayer_only`]']
	expect(clausesOf(locked, 'modpack', serverEnvironmentClauses('modpack', null, true))).toEqual(all)
	expect(serverEnvironmentClauses('mod', null, false)).toEqual(all)
	expect(serverEnvironmentClauses('mod', 'player', false)).toEqual(['environment = `client_only`'])
	expect(serverEnvironmentClauses('shader', 'player', false)).toBeUndefined()
})
