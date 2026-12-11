import type { SharedInstanceUpdateDiff } from '@amberite/contracts/engine'
import { describe, expect, it } from 'vite-plus/test'

import { sharedDiffItems } from './share-diff.ts'

describe('sharedDiffItems', () => {
	it('maps share diffs, URL-encodes file names, and flags external additions', () => {
		const diffs: SharedInstanceUpdateDiff[] = [
			{
				type: 'added',
				fileName: 'mods/my mod #1.jar',
				projectId: null,
				projectName: null,
				currentVersionName: null,
				newVersionName: null,
				disabled: false,
			},
			{
				type: 'updated',
				fileName: 'mods/sodium.jar',
				projectId: 'AANobbMI',
				projectName: 'Sodium',
				currentVersionName: '0.5.0',
				newVersionName: '0.6.0',
				disabled: true,
			},
			{
				type: 'config_files_updated',
				projectId: null,
				projectName: null,
				fileName: null,
				currentVersionName: null,
				newVersionName: null,
				configFileCount: 2,
				configFileNames: ['config/a.toml', 'config/b.json'],
			},
		]

		expect(sharedDiffItems(diffs)).toEqual([
			{
				type: 'added',
				fileName: encodeURIComponent('mods/my mod #1.jar'),
				disabled: false,
				external: true,
			},
			{
				type: 'updated',
				projectName: 'Sodium',
				fileName: encodeURIComponent('mods/sodium.jar'),
				currentVersionName: '0.5.0',
				newVersionName: '0.6.0',
				disabled: true,
				external: false,
			},
			{
				type: 'config_files_updated',
				fileCount: 2,
				fileNames: ['config/a.toml', 'config/b.json'],
				external: false,
			},
		])
	})
})
