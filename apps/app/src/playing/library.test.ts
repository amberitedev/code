import { instanceList } from '@amberite/client-runtime/instanceList'
import type { Instance } from '@amberite/contracts/engine'
import { describe, expect, it } from 'vitest'

import {
	defaultLibraryDisplay,
	filterValues,
	libraryGroups,
	UNGROUPED,
	visibleEntries,
} from './library.ts'
import { instance, onCore, share } from './testInstance.ts'

const noGroups = { groups: [], memberships: {} }

const names = (groups: ReturnType<typeof libraryGroups>) =>
	groups.map((group) => [group.name, group.entries.map((entry) => entry.id)])

const local = (instances: ReadonlyArray<Instance>) =>
	instanceList({ local: instances, servers: [], shares: [] })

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
			visibleEntries(local(instances), new Set(['Hidden survival'])),
			' SURV ',
			{ ...defaultLibraryDisplay, sortBy: 'name', groupBy: 'none' },
			noGroups,
		)
		expect(names(groups)).toEqual([['', ['Survival', 'Survival 2']]])
	})

	it('sorts names with numbers in order', () => {
		const groups = libraryGroups(
			local([instance('Pack 10'), instance('Pack 9'), instance('pack 1')]),
			'',
			{ ...defaultLibraryDisplay, sortBy: 'name', groupBy: 'none' },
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
				libraryGroups(
					local(instances),
					'',
					{ ...defaultLibraryDisplay, sortBy: 'name', groupBy: 'loader' },
					noGroups,
				),
			),
		).toEqual([
			['Fabric', ['Fabric']],
			['Forge', ['Forge']],
			['Quilt', ['Quilt']],
		])
		expect(
			names(
				libraryGroups(
					local(instances),
					'',
					{ ...defaultLibraryDisplay, sortBy: 'name', groupBy: 'gameVersion' },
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
					local(instances),
					'',
					{ ...defaultLibraryDisplay, sortBy: 'name', groupBy: 'instanceType' },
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
			local([instance('Both'), instance('Faved'), instance('Loose')]),
			'',
			{ ...defaultLibraryDisplay, sortBy: 'name', groupBy: 'group' },
			{
				groups: [
					{ id: 'group:favorites', name: 'Favorites' },
					{ id: 'building', name: 'Building' },
					{ id: 'empty', name: 'Empty' },
				],
				memberships: { Both: ['group:favorites', 'building'], Faved: ['group:favorites'] },
			},
		)
		expect(groups.map((group) => [group.id, group.entries.map((entry) => entry.id)])).toEqual([
			['group:favorites', ['Both', 'Faved']],
			['building', ['Both']],
			['empty', []],
			[UNGROUPED, ['Loose']],
		])
	})
	it('leaves out the ungrouped section when every instance is in a group', () => {
		const groups = libraryGroups(
			local([instance('Faved')]),
			'',
			{ ...defaultLibraryDisplay, sortBy: 'name', groupBy: 'group' },
			{
				groups: [{ id: 'group:favorites', name: 'Favorites' }],
				memberships: { Faved: ['group:favorites'] },
			},
		)
		expect(groups.map((group) => group.id)).toEqual(['group:favorites'])
	})
	it('keeps the instances every filter picks, and drops the groups a filter empties', () => {
		const groups = libraryGroups(
			local([
				instance('Fabric 1.21', { gameVersion: '1.21.1' }),
				instance('Fabric 1.20', { gameVersion: '1.20.1' }),
				instance('Forge 1.21', { loader: 'forge', gameVersion: '1.21.1' }),
			]),
			'',
			{
				...defaultLibraryDisplay,
				sortBy: 'name',
				groupBy: 'group',
				filters: { ...defaultLibraryDisplay.filters, loader: ['fabric'], gameVersion: ['1.21.1'] },
			},
			{
				groups: [{ id: 'empty', name: 'Empty' }],
				memberships: {},
			},
		)
		expect(names(groups)).toEqual([['', ['Fabric 1.21']]])
	})

	it('sorts, groups and filters servers and shares to install with the instances', () => {
		const entries = instanceList({
			local: [instance('Survival')],
			servers: [onCore('Lobby', { loader: null, gameVersion: null })],
			shares: [share('Theirs', { loader: 'forge' }), share('Mine', { owned: true })],
		})
		const by = (display: Partial<typeof defaultLibraryDisplay>) =>
			names(libraryGroups(entries, '', { ...defaultLibraryDisplay, ...display }, noGroups))

		expect(by({ sortBy: 'name', groupBy: 'instanceType' })).toEqual([
			['custom', ['Survival']],
			['notInstalled', ['Mine', 'Theirs']],
			['server', ['Lobby']],
		])
		expect(
			by({
				filters: { ...defaultLibraryDisplay.filters, sharing: ['shared'], owner: ['others'] },
			}),
		).toEqual([['', ['Theirs']]])
		expect(filterValues(entries, 'loader')).toEqual(['fabric', 'vanilla', 'forge'])
	})
})
