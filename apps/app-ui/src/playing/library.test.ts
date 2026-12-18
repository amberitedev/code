import { describe, expect, it } from 'vitest'

import { libraryGroups, UNGROUPED } from './library.ts'
import { instance } from './testInstance.ts'

const noGroups = { groups: [], memberships: {} }

const names = (groups: ReturnType<typeof libraryGroups>) =>
	groups.map((group) => [group.name, group.instances.map((instance) => instance.name)])

describe('libraryGroups', () => {
	it('leaves out hidden and locked instances and matches the search by name', () => {
		const instances = [
			instance('Survival'),
			instance('Survival 2'),
			instance('Hidden survival'),
			instance('Locked survival', { launchBlocked: true }),
			instance('Creative'),
		]
		const groups = libraryGroups(
			instances,
			new Set(['Hidden survival']),
			' SURV ',
			{ sortBy: 'name', groupBy: 'none' },
			noGroups,
		)
		expect(names(groups)).toEqual([['', ['Survival', 'Survival 2']]])
	})

	it('sorts names with numbers in order', () => {
		const groups = libraryGroups(
			[instance('Pack 10'), instance('Pack 9'), instance('pack 1')],
			new Set(),
			'',
			{ sortBy: 'name', groupBy: 'none' },
			noGroups,
		)
		expect(names(groups)).toEqual([['', ['pack 1', 'Pack 9', 'Pack 10']]])
	})

	it('puts the common loaders first and the newest game version first', () => {
		const instances = [
			instance('Quilt', { loader: 'quilt' }),
			instance('Forge', { loader: 'forge', gameVersion: '1.20.1' }),
			instance('Fabric', { gameVersion: '1.9' }),
		]
		expect(
			names(
				libraryGroups(instances, new Set(), '', { sortBy: 'name', groupBy: 'loader' }, noGroups),
			),
		).toEqual([
			['Fabric', ['Fabric']],
			['Forge', ['Forge']],
			['Quilt', ['Quilt']],
		])
		expect(
			names(
				libraryGroups(
					instances,
					new Set(),
					'',
					{ sortBy: 'name', groupBy: 'gameVersion' },
					noGroups,
				),
			),
		).toEqual([
			['1.21.1', ['Quilt']],
			['1.20.1', ['Forge']],
			['1.9', ['Fabric']],
		])
	})

	it('groups servers, modpacks and custom instances by their link', () => {
		const instances = [
			instance('Custom'),
			instance('Pack', { link: { _tag: 'ModrinthModpack', projectId: 'p', versionId: 'v' } }),
			instance('Server', { link: { _tag: 'ServerProject', projectId: 's' } }),
		]
		expect(
			names(
				libraryGroups(
					instances,
					new Set(),
					'',
					{ sortBy: 'name', groupBy: 'instanceType' },
					noGroups,
				),
			),
		).toEqual([
			['custom', ['Custom']],
			['modpack', ['Pack']],
			['server', ['Server']],
		])
	})
	it('shows an instance in each of its groups, every group even when empty, and the rest last', () => {
		const groups = libraryGroups(
			[instance('Both'), instance('Faved'), instance('Loose')],
			new Set(),
			'',
			{ sortBy: 'name', groupBy: 'group' },
			{
				groups: [
					{ id: 'group:favorites', name: 'Favorites' },
					{ id: 'building', name: 'Building' },
					{ id: 'empty', name: 'Empty' },
				],
				memberships: { Both: ['group:favorites', 'building'], Faved: ['group:favorites'] },
			},
		)
		expect(groups.map((group) => [group.id, group.instances.map(({ name }) => name)])).toEqual([
			['group:favorites', ['Both', 'Faved']],
			['building', ['Both']],
			['empty', []],
			[UNGROUPED, ['Loose']],
		])
	})
	it('leaves out the ungrouped section when every instance is in a group', () => {
		const groups = libraryGroups(
			[instance('Faved')],
			new Set(),
			'',
			{ sortBy: 'name', groupBy: 'group' },
			{
				groups: [{ id: 'group:favorites', name: 'Favorites' }],
				memberships: { Faved: ['group:favorites'] },
			},
		)
		expect(groups.map((group) => group.id)).toEqual(['group:favorites'])
	})
})
