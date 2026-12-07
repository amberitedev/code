import { expect, test } from 'vite-plus/test'

import { canDropFileOnTarget } from './composables/file-drag-state.ts'
import { joinDisplayPath } from './utils.ts'

test('joinDisplayPath matches base separator and strips redundant slashes', () => {
	expect(joinDisplayPath(undefined, 'mods/sodium.jar')).toBe('mods/sodium.jar')
	expect(joinDisplayPath('/srv/mc/', '/mods/sodium.jar')).toBe('/srv/mc/mods/sodium.jar')
	expect(joinDisplayPath('C:\\mc\\', '/mods/sodium.jar')).toBe('C:\\mc\\mods\\sodium.jar')
	expect(joinDisplayPath('/srv/mc', '/')).toBe('/srv/mc')
})

test('canDropFileOnTarget blocks self and descendants of a directory', () => {
	const dir = { name: 'mods', type: 'directory', path: '/mods' }
	expect(canDropFileOnTarget(dir, '/mods')).toBe(false)
	expect(canDropFileOnTarget(dir, '/mods/sub')).toBe(false)
	expect(canDropFileOnTarget(dir, '/mods-backup')).toBe(true)
	expect(canDropFileOnTarget({ name: 'a.jar', type: 'file', path: '/a.jar' }, '/mods')).toBe(true)
})
