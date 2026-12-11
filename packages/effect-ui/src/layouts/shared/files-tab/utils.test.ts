import { expect, test } from 'vite-plus/test'

import { joinDisplayPath } from './utils.ts'

test('joinDisplayPath matches base separator and strips redundant slashes', () => {
	expect(joinDisplayPath(undefined, 'mods/sodium.jar')).toBe('mods/sodium.jar')
	expect(joinDisplayPath('/srv/mc/', '/mods/sodium.jar')).toBe('/srv/mc/mods/sodium.jar')
	expect(joinDisplayPath('C:\\mc\\', '/mods/sodium.jar')).toBe('C:\\mc\\mods\\sodium.jar')
	expect(joinDisplayPath('/srv/mc', '/')).toBe('/srv/mc')
})

