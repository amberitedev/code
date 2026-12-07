import { expect, it } from 'vite-plus/test'

import { toShareableConfigPath } from './config-files.ts'

it('a config file under config/ is shareable as config/...', () => {
	expect(toShareableConfigPath('/config/sodium/options.json')).toBe('config/sodium/options.json')
	expect(toShareableConfigPath('config/Iris.PROPERTIES')).toBe('config/Iris.PROPERTIES')
})

it('anything else is not', () => {
	expect(toShareableConfigPath('config')).toBeUndefined()
	expect(toShareableConfigPath('mods/sodium.jar')).toBeUndefined()
	expect(toShareableConfigPath('config/mod.jar')).toBeUndefined()
	expect(toShareableConfigPath('config/.hidden/options.json')).toBeUndefined()
	expect(toShareableConfigPath('config/trailing./options.json')).toBeUndefined()
})
