import type { ContentGroup, ContentRow, Instance } from '@amberite/contracts/engine'
import { describe, expect, it } from '@effect/vitest'

import { applyGroupChange, GroupChange } from './content-groups.ts'
import { defaultContentView, layOut } from './content-view.ts'
import { toEntry } from './content.ts'

const names = {
	projects: new Map(),
	versions: new Map(),
	teams: new Map(),
	organizations: new Map(),
}

const entry = (row: Partial<ContentRow> & Pick<ContentRow, 'file_name'>) =>
	toEntry(
		{
			path: `mods/${row.file_name.replace('.disabled', '')}`,
			hash: row.file_name,
			size: 1,
			enabled: !row.file_name.endsWith('.disabled'),
			locked: false,
			project_type: 'mod',
			project_id: null,
			version_id: null,
			update_version_id: null,
			modified: null,
			source_kind: null,
			embedded_metadata: null,
			...row,
		},
		names,
		{ member: false, locked: false },
	)

const group = (id: string, itemKeys: ReadonlyArray<string>): ContentGroup => ({
	id,
	projectType: 'mod',
	name: id,
	itemKeys,
})

const show = (options: Partial<Parameters<typeof layOut>[0]>) =>
	layOut({
		where: { _tag: 'Local' },
		instance: null,
		entries: [],
		view: defaultContentView,
		address: undefined,
		searches: {},
		groups: [],
		retained: [],
		createdGroups: [],
		...options,
	})

const titles = (entries: ReadonlyArray<{ readonly title: string }>) =>
	entries.map(({ title }) => title)

describe('groups', () => {
	const entries = [
		entry({ file_name: 'sodium-2.jar', project_id: 'sodium' }),
		entry({ file_name: 'own.jar.disabled' }),
		entry({ file_name: 'loose.jar' }),
	]
	const groups = [
		group('speed', ['project:sodium', 'project:gone']),
		group('mine', ['file:own.jar']),
	]
	const custom = { ...defaultContentView, groupBy: { mod: 'custom' as const } }
	const sections = (options: Partial<Parameters<typeof layOut>[0]>) =>
		show({ entries, groups, view: custom, ...options }).sections.map(({ id, entries }) => [
			id,
			titles(entries),
		])

	it('hold an updated project and a turned off file, and leave the rest ungrouped', () => {
		expect(sections({})).toEqual([
			['speed', ['sodium-2.jar']],
			['mine', ['own.jar']],
			['ungrouped', ['loose.jar']],
		])
	})

	it('hide while a search leaves them empty, except one made during it', () => {
		expect(sections({ searches: { mod: 'loose' }, createdGroups: ['mine'] })).toEqual([
			['mine', []],
			['ungrouped', ['loose.jar']],
		])
	})

	it('take an item out of the group it was in when it moves to another', () => {
		const move = GroupChange.Move({
			projectType: 'mod',
			itemKeys: ['project:sodium'],
			groupId: 'mine',
		})
		expect(applyGroupChange(groups, move).map(({ itemKeys }) => itemKeys)).toEqual([
			['project:gone'],
			['file:own.jar', 'project:sodium'],
		])
	})
})

describe('tabs', () => {
	const entries = [
		entry({ file_name: 'a.jar' }),
		entry({ file_name: 'b.jar.disabled' }),
		entry({ file_name: 'x.zip', project_type: 'shaderpack' }),
		entry({ file_name: 'y.zip', project_type: 'shaderpack' }),
	]

	it('keep their own search, filters and sort', () => {
		const view = {
			...defaultContentView,
			sorts: { mod: { field: 'name' as const, direction: 'desc' as const } },
			filters: { mod: { state: ['disabled'] } },
		}
		const searches = { mod: 'b' }
		expect(titles(show({ entries, view, searches, address: 'mod' }).shown)).toEqual(['b.jar'])
		expect(titles(show({ entries, view, searches, address: 'shader' }).shown)).toEqual([
			'x.zip',
			'y.zip',
		])
	})

	it('open on the address, else the last one, else the first with content', () => {
		const view = { ...defaultContentView, type: 'datapack' as const }
		const shaders = entries.slice(2)
		expect(show({ entries, view, address: 'shaderpack' }).type).toBe('shader')
		expect(show({ entries, view }).type).toBe('datapack')
		expect(show({ entries: shaders }).type).toBe('shader')
		expect(show({ entries: shaders, view, address: 'plugin' }).type).toBe('datapack')
	})

	it('follow the loader', () => {
		const types = (loader: Instance['loader'], where: 'Local' | 'Core') =>
			show({
				instance: { loader, sharedInstance: null },
				where: where === 'Local' ? { _tag: 'Local' } : { _tag: 'Core', coreId: 'c', name: 'Home' },
			}).types
		expect(types('vanilla', 'Local')).toEqual(['resourcepack', 'datapack'])
		expect(types('paper', 'Core')).toEqual(['plugin', 'datapack'])
	})
})

it('a file turned back on stays listed under Disabled until the list is asked for again', () => {
	const entries = [entry({ file_name: 'a.jar' }), entry({ file_name: 'b.jar.disabled' })]
	const view = { ...defaultContentView, filters: { mod: { state: ['disabled'] } } }
	expect(titles(show({ entries, view, retained: ['mods/a.jar'] }).shown)).toEqual([
		'a.jar',
		'b.jar',
	])
	expect(titles(show({ entries, view }).shown)).toEqual(['b.jar'])
})
