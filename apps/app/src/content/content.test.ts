import type { ContentRow } from '@amberite/contracts/engine'
import { expect, it } from '@effect/vitest'

import { pack } from '../states/servers.ts'
import { type Names, toEntry } from './content.ts'

const row: ContentRow = {
	path: 'mods/sodium-0.8.jar',
	file_name: 'sodium-0.8.jar',
	hash: 'hash',
	size: 1,
	enabled: true,
	locked: false,
	project_type: 'mod',
	project_id: pack.project.id,
	version_id: 'v',
	update_version_id: null,
	modified: null,
	source_kind: 'local',
	embedded_metadata: null,
	saved: {
		project: {
			id: pack.project.id,
			slug: 'sodium',
			title: 'Sodium',
			icon_url: 'https://cdn.modrinth.com/sodium.webp',
			license: { id: 'MIT', name: 'MIT' },
			categories: ['optimization'],
			additional_categories: [],
		},
		version: {
			id: 'v',
			version_number: '0.8',
			file_name: 'sodium-0.8.jar',
			date_published: '2026-01-01T00:00:00Z',
		},
		environment: 'client_only',
		owner: { id: 'u', name: 'jelly', avatar_url: null, type: 'user' },
	},
}

const nothing: Names = {
	projects: new Map(),
	versions: new Map(),
	teams: new Map(),
	organizations: new Map(),
}
const mine = { member: false, locked: false }

it('a file has its saved names until Modrinth answers', () => {
	const saved = toEntry(row, nothing, mine)
	expect(saved.title).toBe('Sodium')
	expect(saved.project?.iconUrl).toBe('https://cdn.modrinth.com/sodium.webp')
	expect(saved.version?.versionNumber).toBe('0.8')
	expect(saved.owner?.name).toBe('jelly')

	const projects = new Map([[pack.project.id, pack.project]])
	const answered = toEntry(row, { ...nothing, projects }, mine)
	expect(answered.title).toBe(pack.project.title)
	expect(answered.owner?.name).toBe('jelly')
})
