import { describe, expect, it } from 'vite-plus/test'

import { isConfigurationDiff, isDependencyDiff, showsExternalWarning } from './utils.ts'

describe('installation-settings utils', () => {
	it('classifies dependency vs configuration diffs and external warnings', () => {
		expect(isDependencyDiff({ type: 'added' })).toBe(true)
		expect(isDependencyDiff({ type: 'loader_updated' })).toBe(false)
		expect(isConfigurationDiff({ type: 'loader_updated' })).toBe(true)
		expect(isConfigurationDiff({ type: 'config_files_updated' })).toBe(true)
		expect(isConfigurationDiff({ type: 'updated' })).toBe(false)

		expect(showsExternalWarning({ type: 'added', external: true }, true)).toBe(true)
		expect(showsExternalWarning({ type: 'removed', external: true }, true)).toBe(false)
		expect(showsExternalWarning({ type: 'added', external: true }, false)).toBe(false)
		expect(showsExternalWarning({ type: 'loader_updated', external: true }, true)).toBe(false)
	})
})
