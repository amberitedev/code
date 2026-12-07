import { describe, expect, test } from 'vite-plus/test'

import { makeVIntl } from '../composables/i18n.ts'
import {
	formatContentTypeSentence,
	formatFileItemType,
	formatProjectTypeSentence,
	formatReportItemType,
	formatReportType,
	getProjectTypeCategoryMessage,
	getProjectTypeSentenceMessage,
	getProjectTypeTitleMessage,
	normalizeProjectType,
} from './common-messages.ts'

const { formatMessage } = makeVIntl('en-US', {})

describe('common-messages', () => {
	test('normalizes project type aliases and resolves fallback descriptors', () => {
		expect(normalizeProjectType('shaderpack')).toBe('shader')
		expect(normalizeProjectType('minecraft_java_server')).toBe('server')
		expect(normalizeProjectType('mod')).toBe('mod')

		expect(getProjectTypeCategoryMessage('shaderpack').id).toBe('project-type.shader.category')
		expect(getProjectTypeTitleMessage('minecraft_java_server').id).toBe(
			'project-type.server.capital',
		)
		expect(getProjectTypeSentenceMessage(undefined).id).toBe('project-type.project.lowercase')
		expect(getProjectTypeSentenceMessage('unknown-type').id).toBe('project-type.project.lowercase')
		expect(getProjectTypeSentenceMessage('toString').id).toBe('project-type.project.lowercase')
	})

	test('formats project and content type sentences with plurals and fallbacks', () => {
		expect(formatProjectTypeSentence(formatMessage, 'mod')).toBe('mod')
		expect(formatProjectTypeSentence(formatMessage, 'mod', 3)).toBe('mods')
		expect(formatProjectTypeSentence(formatMessage, 'shaderpack', 2)).toBe('shaders')
		expect(formatProjectTypeSentence(formatMessage, undefined, 1)).toBe('project')

		expect(formatContentTypeSentence(formatMessage, 'datapack', 2)).toBe('data packs')
		expect(formatContentTypeSentence(formatMessage, undefined, 1)).toBe('item')
		expect(formatContentTypeSentence(formatMessage, undefined, 2)).toBe('items')
		expect(formatContentTypeSentence(formatMessage, '', 2, 'content')).toBe('content')
	})

	test('formats report item types and report types with fallback capitalization', () => {
		expect(formatReportItemType(formatMessage, 'version')).toBe('version')
		expect(formatReportItemType(formatMessage, 'unknown')).toBe('content')
		expect(formatReportItemType(formatMessage, undefined)).toBe('content')
		expect(formatReportItemType(formatMessage, 'toString')).toBe('content')

		expect(formatReportType(formatMessage, undefined)).toBe('')
		expect(formatReportType(formatMessage, '')).toBe('')
		expect(formatReportType(formatMessage, 'copyright')).toBe('Reuploaded work')
		expect(formatReportType(formatMessage, 'custom-reason')).toBe('Custom reason')
		expect(formatReportType(formatMessage, 'toString')).toBe('ToString')
	})

	test('formats file item types for directories and files', () => {
		expect(formatFileItemType(formatMessage, 'directory')).toBe('folder')
		expect(formatFileItemType(formatMessage, 'directory', true)).toBe('folders')
		expect(formatFileItemType(formatMessage, 'file')).toBe('file')
		expect(formatFileItemType(formatMessage, undefined, true)).toBe('files')
	})
})
