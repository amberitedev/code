import { expect, it } from 'vite-plus/test'

import { followValue } from './follow-value.ts'

it("an owner's late echo doesn't undo what was typed since, and a reset does", () => {
	const value = followValue('fov')
	value.report('fov:')
	value.report('fov:9')
	expect(value.follow('fov:')).toBe(false)
	expect(value.follow('fov:9')).toBe(false)
	expect(value.follow('fov')).toBe(true)
})
