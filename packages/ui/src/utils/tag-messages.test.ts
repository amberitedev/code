import { describe, expect, test } from 'vite-plus/test'

import { makeVIntl } from '../composables/i18n.ts'
import {
	formatCategory,
	formatCategoryHeader,
	formatLoader,
	formatTag,
	getCategoryHeaderMessage,
	getCategoryMessage,
	getLoaderMessage,
	getTagMessage,
	sortTagsForDisplay,
} from './tag-messages.ts'

const { formatMessage } = makeVIntl('en-US', {})

describe('tag-messages', () => {
	test('sorts categories, default loaders, then other loaders alphabetically without mutating input', () => {
		const input = ['quilt', 'worldgen', 'neoforge', 'paper', 'adventure', 'fabric', 'iris']
		const sorted = sortTagsForDisplay(input)

		expect(sorted).toEqual([
			'adventure',
			'worldgen',
			'fabric',
			'iris',
			'neoforge',
			'paper',
			'quilt',
		])
		expect(input).toEqual(['quilt', 'worldgen', 'neoforge', 'paper', 'adventure', 'fabric', 'iris'])
	})

	test('resolves tag descriptors respecting enforceType and ignoring prototype keys', () => {
		expect(getTagMessage('fabric', 'loader')?.id).toBe('tag.loader.fabric')
		expect(getTagMessage('fabric', 'category')).toBeUndefined()
		expect(getTagMessage('adventure', 'category')?.id).toBe('tag.category.adventure')
		expect(getTagMessage('adventure', 'loader')).toBeUndefined()
		expect(getTagMessage('adventure')?.id).toBe('tag.category.adventure')
		expect(getLoaderMessage('neoforge')?.id).toBe('tag.loader.neoforge')
		expect(getCategoryMessage('worldgen')?.id).toBe('tag.category.worldgen')
		expect(getTagMessage('toString')).toBeUndefined()
		expect(getCategoryHeaderMessage('performance impact')?.id).toBe(
			'header.category.performance-impact',
		)
		expect(getCategoryHeaderMessage('toString')).toBeUndefined()
	})

	test('formats known tags and headers and capitalizes unknown ones', () => {
		expect(formatLoader(formatMessage, 'neoforge')).toBe('NeoForge')
		expect(formatLoader(formatMessage, 'customLoader')).toBe('CustomLoader')
		expect(formatCategory(formatMessage, 'worldgen')).toBe('World Generation')
		expect(formatCategory(formatMessage, 'fabric')).toBe('Fabric')
		expect(formatTag(formatMessage, 'bta-babric')).toBe('BTA (Babric)')
		expect(formatTag(formatMessage, '')).toBe('')
		expect(formatCategoryHeader(formatMessage, 'resolutions')).toBe('Resolution')
		expect(formatCategoryHeader(formatMessage, 'other')).toBe('Other')
	})
})
