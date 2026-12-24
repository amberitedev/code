import { expect, it } from '@effect/vitest'

import { copyName } from './instance.ts'

it('numbers the copies of an instance', () => {
	expect(copyName('Survival')).toBe('Survival (2)')
	expect(copyName('Survival (2)')).toBe('Survival (3)')
	expect(copyName('Pack (Fabric)')).toBe('Pack (Fabric) (2)')
})
