import { expect, test } from 'vite-plus/test'

import {
	DIRECTORY_ICONS,
	getBlockchainColor,
	getBlockchainIcon,
	getCurrencyColor,
	getCurrencyIcon,
	getDirectoryIcon,
	getFileIcon,
	getProjectStatusColor,
	getProjectStatusIcon,
	getProjectTypeIcon,
	PROJECT_STATUS_ICONS,
	PROJECT_TYPE_ICONS,
} from './auto-icons.ts'

test('resolves project, directory, file, and payment/chain icons with fallbacks', () => {
	expect(getProjectTypeIcon('modpack')).toBe(PROJECT_TYPE_ICONS.modpack)
	expect(getProjectTypeIcon('server')).toBe(PROJECT_TYPE_ICONS.mod)
	expect(getProjectStatusIcon('approved')).toBe(PROJECT_STATUS_ICONS.approved)
	expect(getProjectStatusColor('rejected')).toBe('red')
	expect(getDirectoryIcon('ResourcePacks')).toBe(DIRECTORY_ICONS.resourcepacks)
	expect(getDirectoryIcon('unknown-dir')).toBe(DIRECTORY_ICONS._default)
	expect(getFileIcon('server.properties')).toBe(getFileIcon('readme.txt'))
	expect(getFileIcon('mod.jar')).toBe(getFileIcon('pack.zip'))
	expect(getCurrencyIcon('usdc')).not.toBeNull()
	expect(getCurrencyColor('usdc')).toBe('text-blue')
	expect(getCurrencyIcon('usd')).toBeNull()
	expect(getCurrencyColor('usd')).toBe('text-contrast')
	expect(getBlockchainIcon('polygon-pos')).not.toBeNull()
	expect(getBlockchainColor('polygon-pos')).toBe('text-purple')
	expect(getBlockchainIcon('eth')).toBeNull()
})
