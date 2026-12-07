import { expect, test } from 'vite-plus/test'

import { computeScrollIndicator } from './scroll-indicator.ts'

test('computes top and bottom fade visibility respecting tolerance', () => {
	expect(computeScrollIndicator({ scrollTop: 0, scrollHeight: 100, clientHeight: 100 })).toEqual({
		showTopFade: false,
		showBottomFade: false,
	})
	expect(computeScrollIndicator({ scrollTop: 0, scrollHeight: 300, clientHeight: 100 })).toEqual({
		showTopFade: false,
		showBottomFade: true,
	})
	expect(computeScrollIndicator({ scrollTop: 50, scrollHeight: 300, clientHeight: 100 })).toEqual({
		showTopFade: true,
		showBottomFade: true,
	})
	expect(computeScrollIndicator({ scrollTop: 200, scrollHeight: 300, clientHeight: 100 })).toEqual({
		showTopFade: true,
		showBottomFade: false,
	})
})
