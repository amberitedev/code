import { describe, expect, it } from 'vitest'

import { defaultInstanceName, loaderVersionsFor, offeredGameVersions } from './newInstance.ts'

const versions = [
	{ version: '24w10a', versionType: 'snapshot' },
	{ version: '1.21.1', versionType: 'release' },
	{ version: '1.20.1', versionType: 'release' },
]

describe('offeredGameVersions', () => {
	it('offers releases, and snapshots when asked', () => {
		expect(offeredGameVersions(versions, 'any', false)).toEqual(['1.21.1', '1.20.1'])
		expect(offeredGameVersions(versions, 'any', true)).toEqual(['24w10a', '1.21.1', '1.20.1'])
	})

	it("keeps to the loader's versions, and waits for them", () => {
		expect(offeredGameVersions(versions, new Set(['1.20.1']), false)).toEqual(['1.20.1'])
		expect(offeredGameVersions(versions, undefined, false)).toBeUndefined()
	})
})

it('names an instance by its loader and game version', () => {
	expect(defaultInstanceName('fabric', '1.21.1', [])).toBe('Fabric 1.21.1')
	expect(defaultInstanceName('vanilla', '1.21.1', ['Fabric 1.21.1'])).toBe('Vanilla 1.21.1')
	expect(defaultInstanceName('fabric', '1.21.1', ['Fabric 1.21.1', 'Fabric 1.21.1 (1)'])).toBe(
		'Fabric 1.21.1 (2)',
	)
})

describe('loaderVersionsFor', () => {
	const loader = (id: string) => ({ id, url: '', stable: true })

	it("reads the game version's loaders, its group's, or those for every version", () => {
		expect(
			loaderVersionsFor(
				{ gameVersions: [{ id: '1.20.1', stable: true, loaders: [loader('a')] }] },
				'1.20.1',
			),
		).toEqual([loader('a')])
		expect(
			loaderVersionsFor(
				{
					gameVersions: [{ id: '1.20.1', stable: true, versionGroup: 'g', loaders: [] }],
					versionGroups: [{ id: 'g', loaders: [loader('b')] }],
				},
				'1.20.1',
			),
		).toEqual([loader('b')])
		expect(
			loaderVersionsFor(
				{ gameVersions: [{ id: '${modrinth.gameVersion}', stable: true, loaders: [loader('c')] }] },
				'1.21.1',
			),
		).toEqual([loader('c')])
		expect(loaderVersionsFor({ gameVersions: [] }, '1.21.1')).toEqual([])
	})
})
