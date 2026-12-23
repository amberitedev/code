import { expect, it } from '@effect/vitest'

import { pageItems } from './Pagination.ts'

it('shows the current page and the next one, with the ends and gaps around them', () => {
	expect(pageItems(1, 2)).toEqual([1, 2])
	expect(pageItems(1, 9)).toEqual([1, 2, '-', 9])
	expect(pageItems(5, 9)).toEqual([1, '-', 5, 6, '-', 9])
	expect(pageItems(9, 9)).toEqual([1, '-', 8, 9])
})
