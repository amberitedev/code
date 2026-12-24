import { instanceList } from '@amberite/client-runtime/instanceList'
import type { Instance } from '@amberite/contracts/engine'
import { describe, expect, it } from 'vitest'

import {
	defaultLibraryView,
	filterValues,
	followHoldings,
	installsAfter,
	type LibraryDisplay,
	libraryGroups,
	type LibraryView,
	moveCards,
	noSelection,
	pickableCards,
	reorderGroups,
	tabEntries,
	togglePick,
	UNGROUPED,
	visibleEntries,
} from './library.ts'
import { instance, onCore, share } from './testInstance.ts'

const noGroups = { groups: [], memberships: {} }

const names = (groups: ReturnType<typeof libraryGroups>) =>
	groups.map((group) => [group.name, group.entries.map((entry) => entry.id)])

const local = (instances: ReadonlyArray<Instance>) =>
	instanceList({ local: instances, servers: [], shares: [] })

const byName: LibraryDisplay = {
	sort: { field: 'name', direction: 'asc' },
	groupBy: 'none',
	collapsed: [],
}

/** The default view with the tab's display changed, by name and ungrouped unless said. */
const viewing = (
	display: Partial<LibraryDisplay> = {},
	{ tab = 'installed', ...view }: Partial<LibraryView> = {},
): LibraryView => ({
	...defaultLibraryView,
	...view,
	tab,
	displays: { ...defaultLibraryView.displays, [tab]: { ...byName, ...display } },
})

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
			viewing({}, { search: ' SURV ' }),
			noGroups,
		)
		expect(names(groups)).toEqual([['', ['Survival', 'Survival 2']]])
	})

	it('sorts names with numbers in order', () => {
		const groups = libraryGroups(
			local([instance('Pack 10'), instance('Pack 9'), instance('pack 1')]),
			viewing({}),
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
			names(libraryGroups(local(instances), viewing({ groupBy: 'loader' }), noGroups)),
		).toEqual([
			['Fabric', ['Fabric']],
			['Forge', ['Forge']],
			['Quilt', ['Quilt']],
		])
		expect(
			names(libraryGroups(local(instances), viewing({ groupBy: 'gameVersion' }), noGroups)),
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
			names(libraryGroups(local(instances), viewing({ groupBy: 'instanceType' }), noGroups)),
		).toEqual([
			['custom', ['Custom']],
			['modpack', ['Pack']],
			['server', ['Server']],
		])
	})
	it('shows an instance in each of its groups, every group even when empty, and the rest last', () => {
		const groups = libraryGroups(
			local([instance('Both'), instance('Faved'), instance('Loose')]),
			viewing({ groupBy: 'group' }),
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
	it('leaves out the ungrouped section and Favorites when nothing is in them', () => {
		const groups = libraryGroups(local([instance('Built')]), viewing({ groupBy: 'group' }), {
			groups: [
				{ id: 'group:favorites', name: 'Favorites' },
				{ id: 'building', name: 'Building' },
			],
			memberships: { Built: ['building'] },
		})
		expect(groups.map((group) => group.id)).toEqual(['building'])
	})
	it('keeps the instances every filter picks, and drops the groups a filter empties', () => {
		const groups = libraryGroups(
			local([
				instance('Fabric 1.21', { gameVersion: '1.21.1' }),
				instance('Fabric 1.20', { gameVersion: '1.20.1' }),
				instance('Forge 1.21', { loader: 'forge', gameVersion: '1.21.1' }),
			]),
			viewing(
				{ groupBy: 'group' },
				{
					filters: { ...defaultLibraryView.filters, loader: ['fabric'], gameVersion: ['1.21.1'] },
				},
			),
			{
				groups: [{ id: 'empty', name: 'Empty' }],
				memberships: {},
			},
		)
		expect(names(groups)).toEqual([['', ['Fabric 1.21']]])
	})

	it('turns a sort around but not the order of the groups', () => {
		const instances = [
			instance('A', { gameVersion: '1.20.1' }),
			instance('B', { gameVersion: '1.21.1' }),
			instance('C', { gameVersion: '1.21.1' }),
		]
		const view = viewing({ sort: { field: 'name', direction: 'desc' }, groupBy: 'gameVersion' })
		expect(names(libraryGroups(local(instances), view, noGroups))).toEqual([
			['1.21.1', ['C', 'B']],
			['1.20.1', ['A']],
		])
	})

	const everything = instanceList({
		local: [instance('Survival')],
		servers: [onCore('Lobby', { loader: null, gameVersion: null })],
		shares: [share('Theirs', { loader: 'forge' }), share('Mine', { owned: true })],
	})

	it('lists what is installed on one tab and the shares to install on the other', () => {
		expect(
			names(libraryGroups(everything, viewing({ groupBy: 'instanceType' }), noGroups)),
		).toEqual([
			['custom', ['Survival']],
			['server', ['Lobby']],
		])
		expect(
			names(libraryGroups(everything, viewing({ groupBy: 'loader' }, { tab: 'cloud' }), noGroups)),
		).toEqual([
			['Fabric', ['Mine']],
			['Forge', ['Theirs']],
		])
		expect(filterValues(tabEntries(everything, 'installed'), 'loader')).toEqual(['fabric', ''])
	})

	it('filters shares by who owns them, and never by an instance type', () => {
		const filters = {
			...defaultLibraryView.filters,
			instanceType: ['server'],
			owner: ['others'],
		}
		const view = viewing({}, { tab: 'cloud', filters })
		expect(names(libraryGroups(everything, view, noGroups))).toEqual([['', ['Theirs']]])
	})
})

describe('followHoldings', () => {
	it('opens Cloud while only it has something, and Installed with the first instance', () => {
		expect(followHoldings('installed', null, 'cloud')).toBe('cloud')
		expect(followHoldings('installed', 'installed', 'cloud')).toBe('cloud')
		expect(followHoldings('cloud', 'cloud', 'installed')).toBe('installed')
	})

	it('keeps the tab otherwise, such as the one from the last visit', () => {
		expect(followHoldings('cloud', null, 'installed')).toBe('cloud')
		expect(followHoldings('cloud', 'cloud', 'nothing')).toBe('cloud')
		expect(followHoldings('installed', 'nothing', 'installed')).toBe('installed')
	})
})

describe('reorderGroups', () => {
	it('puts the ungrouped instances between groups and leaves hidden groups in place', () => {
		const own = ['A', 'Hidden', 'B']
		const moved = reorderGroups(own, undefined, [UNGROUPED, 'A', 'B'])
		expect(moved).toEqual({ own: ['Hidden', 'A', 'B'], ungroupedAt: 0 })
	})

	it('keeps the ungrouped last without saving a place', () => {
		expect(reorderGroups(['A', 'B'], 0, ['B', 'A', UNGROUPED])).toEqual({
			own: ['B', 'A'],
			ungroupedAt: undefined,
		})
	})
})

describe('togglePick', () => {
	const cards = ['A', 'B', 'C', 'D'].map((id) => ({ groupId: 'none', id }))
	const pick = (selection: typeof noSelection, id: string, range = false) =>
		togglePick(selection, cards, { groupId: 'none', id }, range)
	const ids = ({ picks }: typeof noSelection) => picks.map(({ id }) => id)

	it('picks and unpicks the range from the last pick to a shift-click', () => {
		const ranged = pick(pick(noSelection, 'D'), 'B', true)
		expect(ids(ranged)).toEqual(['B', 'C', 'D'])
		const fromC = pick(ranged, 'C')
		// Unpicking starts no range.
		expect(ids(pick(fromC, 'A', true))).toEqual(['B', 'D', 'A'])
	})

	it('takes no card of a folded group into a range, unless a search opens it', () => {
		const instances = local([instance('Castle'), instance('Farm'), instance('Tower')])
		const groups = {
			groups: ['one', 'two', 'three'].map((id) => ({ id, name: id })),
			memberships: { Castle: ['one'], Farm: ['two'], Tower: ['three'] },
		}
		const pickable = (search: string) => {
			const view = viewing({ groupBy: 'group', collapsed: ['two'] }, { search })
			return pickableCards(libraryGroups(instances, view, groups), view).map(({ id }) => id)
		}
		expect(pickable('')).toEqual(['Castle', 'Tower'])
		expect(pickable('farm')).toEqual(['Farm'])
	})

	it('picks an instance once for each of its groups', () => {
		const first = togglePick(noSelection, [], { groupId: 'one', id: 'A' }, false)
		const second = togglePick(first, [], { groupId: 'two', id: 'A' }, false)
		expect(second.picks).toHaveLength(2)
	})
})

describe('moveCards', () => {
	const memberships = { A: ['building'], B: ['building', 'farming'], C: ['farming'] }

	it('takes each picked card out of its own group only, and leaves those already there', () => {
		const picks = [
			{ groupId: UNGROUPED, id: 'New' },
			{ groupId: 'building', id: 'A' },
			{ groupId: 'building', id: 'B' },
			{ groupId: 'farming', id: 'C' },
		]
		expect(moveCards(memberships, picks, 'farming')).toEqual([
			{ instanceId: 'New', groupIds: ['farming'] },
			{ instanceId: 'A', groupIds: ['farming'] },
		])
		expect(moveCards(memberships, picks, UNGROUPED)).toEqual([
			{ instanceId: 'A', groupIds: [] },
			{ instanceId: 'B', groupIds: ['farming'] },
			{ instanceId: 'C', groupIds: [] },
		])
	})

	it('copies a card into a group and leaves it in its own, but never out of its groups', () => {
		const picks = [
			{ groupId: 'building', id: 'A' },
			{ groupId: 'building', id: 'B' },
		]
		expect(moveCards(memberships, picks, 'farming', true)).toEqual([
			{ instanceId: 'A', groupIds: ['building', 'farming'] },
		])
		expect(moveCards(memberships, picks, UNGROUPED, true)).toEqual([])
	})
})

describe('installsAfter', () => {
	const install = { shareId: 'share', instanceId: 'local:1', seen: false }
	const run = { instanceId: 'local:1', status: { _tag: 'Running' as const } }

	it('keeps an install from before its run is listed until the run is gone', () => {
		expect(installsAfter([{ ...install, instanceId: null }], [])).toHaveLength(1)
		expect(installsAfter([install], [])).toEqual([install])
		const seen = installsAfter([install], [run])
		expect(seen).toEqual([{ ...install, seen: true }])
		expect(installsAfter(seen, [])).toEqual([])
	})
})
