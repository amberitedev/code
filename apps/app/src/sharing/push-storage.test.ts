import type { StoredShare } from '@amberite/contracts/backend'
import type { SharedInstancePublishPreview } from '@amberite/contracts/engine'
import { ALLOWANCE_BYTES } from '@amberite/contracts/limits'
import { expect, it } from 'vite-plus/test'

import { accountStorage } from './push-storage.ts'

const MiB = 1024 ** 2

const file = (path: string, mib: number, shared = false) => ({
	path,
	size: mib * MiB,
	shared,
	blocked: false,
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

it('counts what is new or changed against the room the shares leave, not what is shared already', () => {
	const files = preview(
		[file('same.txt', 200, true), file('edited.txt', 30, true), file('new.txt', 40)],
		['edited.txt'],
	)
	const chosen = ['same.txt', 'edited.txt', 'new.txt']
	const over = (mib: number) =>
		accountStorage(files, chosen, storage([share('mine', 10), share('other', mib)]))?.over
	expect(over(2992)).toBe(false)
	expect(over(2993)).toBe(true)
})

it('leaves the account out for a share only on your own Core', () => {
	const own = share('mine', 10, { counted: false, used: 0, cores: ['home'] })
	const files = preview([file('big.zip', 100)])
	expect(accountStorage(files, ['big.zip'], storage([own, share('other', 3000)]))).toBeNull()
})
