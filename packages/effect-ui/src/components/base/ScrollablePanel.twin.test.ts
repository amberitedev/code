import OldScrollablePanel from '@modrinth/ui/src/components/base/ScrollablePanel.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { ScrollablePanel } from './ScrollablePanel.ts'

const rows = Array.from({ length: 30 }, (_, index) => `Option ${index + 1}`)

test('a ScrollablePanel that overflows fades its bottom edge, as the original does', () =>
	twin({
		vue: {
			component: OldScrollablePanel,
			slots: { default: () => rows.map((row) => vh('div', { class: 'h-8' }, row)) },
		},
		effect: (h) =>
			ScrollablePanel(h, {
				props: {},
				slots: { default: rows.map((row) => h.div.key(row).class('h-8').children(row)) },
			}),
	}))

test('a ScrollablePanel with scrolling off matches the original', () =>
	twin({
		vue: {
			component: OldScrollablePanel,
			props: { disableScrolling: true, class: 'h-[16rem]' },
			slots: { default: () => rows.slice(0, 3).map((row) => vh('div', row)) },
		},
		effect: (h) =>
			ScrollablePanel(h, {
				props: { disableScrolling: true, class: 'h-[16rem]' },
				slots: { default: rows.slice(0, 3).map((row) => h.div.key(row).children(row)) },
			}),
	}))
