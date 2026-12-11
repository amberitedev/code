import { describe, expect, test } from 'vite-plus/test'

import {
	anchoredAnchorStyle,
	anchoredPanelStyle,
	computeAnchoredPosition,
} from './use-anchored-teleport.ts'

const viewport = { width: 1000, height: 800 }

describe('computeAnchoredPosition', () => {
	test('opens below and aligns start by default', () => {
		const pos = computeAnchoredPosition(
			{ top: 100, right: 200, bottom: 140, left: 100, width: 100, height: 40 },
			{ width: 180, height: 120 },
			viewport,
			'bottom-start',
		)
		expect(pos.resolvedSide).toBe('bottom')
		expect(pos.top).toBe(148)
		expect(pos.left).toBe(100)
		expect(pos.maxHeight).toBeNull()
		expect(pos.visible).toBe(true)
		expect(pos.anchorLeft).toBe(50)
		expect(pos.anchorTop).toBeNull()
		expect(anchoredPanelStyle(pos)).toEqual({
			top: '148px',
			left: '100px',
			visibility: 'visible',
		})
		expect(anchoredAnchorStyle(pos)).toEqual({ left: '50px' })
	})

	test('flips from bottom to top when space below is insufficient and space above is larger', () => {
		const pos = computeAnchoredPosition(
			{ top: 720, right: 200, bottom: 760, left: 100, width: 100, height: 40 },
			{ width: 180, height: 120 },
			viewport,
			'bottom-end',
		)
		expect(pos.resolvedSide).toBe('top')
		expect(pos.top).toBe(592)
		expect(pos.left).toBe(20)
	})

	test('sets maxHeight when vertical panel exceeds available space', () => {
		const pos = computeAnchoredPosition(
			{ top: 400, right: 200, bottom: 440, left: 100, width: 100, height: 40 },
			{ width: 180, height: 600 },
			viewport,
			'bottom-start',
		)
		expect(pos.resolvedSide).toBe('top')
		expect(pos.maxHeight).toBe(384)
		expect(anchoredPanelStyle(pos).maxHeight).toBe('384px')
	})

	test('centers horizontally and falls back to trigger edges near viewport bounds', () => {
		const centered = computeAnchoredPosition(
			{ top: 100, right: 550, bottom: 140, left: 450, width: 100, height: 40 },
			{ width: 200, height: 100 },
			viewport,
			'bottom-center',
		)
		expect(centered.left).toBe(400)

		const leftEdge = computeAnchoredPosition(
			{ top: 100, right: 60, bottom: 140, left: 10, width: 50, height: 40 },
			{ width: 200, height: 100 },
			viewport,
			'bottom-center',
		)
		expect(leftEdge.left).toBe(10)
	})

	test('flips horizontal placement from right to left near right edge', () => {
		const pos = computeAnchoredPosition(
			{ top: 200, right: 960, bottom: 240, left: 900, width: 60, height: 40 },
			{ width: 180, height: 100 },
			viewport,
			'right-start',
		)
		expect(pos.resolvedSide).toBe('left')
		expect(pos.left).toBe(712)
		expect(pos.top).toBe(200)
		expect(pos.anchorTop).toBe(20)
		expect(pos.anchorLeft).toBeNull()
	})
})
