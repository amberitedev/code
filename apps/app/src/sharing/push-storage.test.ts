import type { StoredShare } from '@amberite/contracts/backend'
import type { SharedInstancePublishPreview } from '@amberite/contracts/engine'
import { ALLOWANCE_BYTES } from '@amberite/contracts/limits'
import { describe, expect, it } from 'vite-plus/test'

import { pushStorage } from './push-storage.ts'

const MiB = 1024 ** 2

const file = (path: string, mib: number, shared = false, blocked = false) => ({
	path,
	size: mib * MiB,
	shared,
	blocked,
})

const preview = (
	files: SharedInstancePublishPreview['files'],
	changed: ReadonlyArray<string> = [],
): SharedInstancePublishPreview => ({
	sharedInstanceId: 'mine',
	latestVersion: 1,
	diffs:
		changed.length === 0
			? []
			: [
					{
						type: 'config_files_updated',
						projectId: null,
						projectName: null,
						fileName: null,
						currentVersionName: null,
						newVersionName: null,
						configFileNames: changed,
					},
				],
	files,
})

/** A share whose latest version holds `mib`, on someone else's Core unless `fields` say not. */
const share = (id: string, mib: number, fields: Partial<StoredShare> = {}): StoredShare => ({
	id,
	name: id,
	counted: true,
	used: mib * MiB,
	size: mib * MiB,
	cores: [],
	versions: [{ version: 1, created: '', bytes: mib * MiB, ready: true, current: true }],
	...fields,
})

const storage = (shares: ReadonlyArray<StoredShare>) => ({
	used: shares.reduce((sum, each) => sum + each.used, 0),
	allowance: ALLOWANCE_BYTES,
	shares,
})

describe('pushStorage', () => {
	it('counts a small push over the allowance the other shares fill', () => {
		const push = pushStorage(
			preview([file('world.zip', 100)]),
			['world.zip'],
			storage([share('mine', 10), share('other', 2990)]),
		)
		expect(push).toEqual({
			version: { bytes: 110 * MiB, limit: 1024 * MiB, over: false },
			account: {
				others: 2990 * MiB,
				share: 110 * MiB,
				allowance: ALLOWANCE_BYTES,
				over: true,
			},
		})
	})

	it('adds what is new or changed, not what the last version has already', () => {
		const files = [
			file('same.txt', 20, true),
			file('edited.txt', 30, true),
			file('dropped.txt', 5, true),
			file('new.txt', 40),
			file('blocked.exe', 500, false, true),
		]
		// The last version also holds 45 MiB of mods the preview does not list.
		const push = pushStorage(
			preview(files, ['edited.txt']),
			['dropped.txt', 'new.txt'],
			storage([share('mine', 100)]),
		)
		expect(push.version.bytes).toBe((45 + 20 + 30 + 40) * MiB)
		expect(push.account?.share).toBe((100 + 30 + 40) * MiB)
	})

	it('goes over the share limit with room left on the account', () => {
		const push = pushStorage(preview([file('big.zip', 1025)]), ['big.zip'], storage([]))
		expect(push.version.over).toBe(true)
		expect(push.account?.over).toBe(false)
	})

	it('leaves the account out for a share only on your own Core, or before storage loads', () => {
		const files = preview([file('big.zip', 100)])
		const own = share('mine', 10, { counted: false, used: 0, cores: ['home'] })
		expect(pushStorage(files, ['big.zip'], storage([own, share('other', 3000)])).account).toBeNull()
		expect(pushStorage(files, ['big.zip'], null).account).toBeNull()
	})
})
