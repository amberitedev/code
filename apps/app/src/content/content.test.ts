import type { ContentRow } from '@amberite/contracts/engine'
import { expect, it } from '@effect/vitest'

import { toEntry } from './content.ts'

const row: ContentRow = {
	path: 'mods/sodium-0.8.jar',
	file_name: 'sodium-0.8.jar',
	hash: 'hash',
	size: 1,
	enabled: true,
	locked: false,
	project_type: 'mod',
	project_id: 'sodium-id',
	version_id: 'v',
	update_version_id: null,
	modified: null,
	source_kind: 'local',
	embedded_metadata: null,
	saved: {
		project: {
			id: 'sodium-id',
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

it('a file has the names its list brings, and its own name without them', () => {
	const mine = { member: false, locked: false }
	const entry = toEntry(row, mine)
	expect(entry.title).toBe('Sodium')
	expect(entry.project?.iconUrl).toBe('https://cdn.modrinth.com/sodium.webp')
	expect(entry.version?.versionNumber).toBe('0.8')
	expect(entry.owner?.name).toBe('jelly')

	const { saved: _, ...unnamed } = row
	expect(toEntry(unnamed, mine).title).toBe('sodium-0.8.jar')
})
