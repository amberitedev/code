import { expect, it } from '@effect/vitest'

import { clausesOf, serverClausesOf } from './BrowseFilters.ts'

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
		]),
	).toEqual([
		'game_versions IN [`1.21.1`, `1.21`]',
		'categories = `fabric`',
		'categories = `magic`',
		'categories = `food`',
		'environment IN [`client_only`, `client_only_server_optional`, `client_or_server_prefers_both`, `client_or_server`]',
		'open_source = true',
	])
})

it('server filters name their own fields, and Online means the last ping answered', () => {
	expect(
		serverClausesOf([
			{ type: 'server_status', option: 'online' },
			{ type: 'server_content_type', option: 'modpack' },
			{ type: 'server_category_minecraft_server_features', option: 'bosses' },
			{ type: 'server_category_minecraft_server_features', option: 'pokemon' },
		]),
	).toEqual([
		'minecraft_java_server.ping.data EXISTS',
		'minecraft_java_server.content.kind = `modpack`',
		'categories IN [`bosses`, `pokemon`]',
	])
})
