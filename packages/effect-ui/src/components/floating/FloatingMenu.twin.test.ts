import OldFloatingMenu from '@modrinth/ui/src/components/floating/FloatingMenu.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { FloatingMenu } from './FloatingMenu.ts'

test('FloatingMenu trigger matches the original closed, opened and closed again', () =>
	twin({
		vue: {
			component: OldFloatingMenu,
			props: { placement: 'right' },
			slots: {
				default: () => vh('button', { type: 'button' }, 'Menu'),
				popper: () => vh('div', 'Item 1'),
			},
		},
		effect: (h) =>
			FloatingMenu(h, {
				props: { placement: 'right' },
				slots: {
					default: h.button.attr('type', 'button').children('Menu'),
					popper: h.div.children('Item 1'),
				},
			}),
		steps: [{ click: 'button' }, { click: 'button' }],
	}))

test('hover FloatingMenu trigger matches the original', () =>
	twin({
		vue: {
			component: OldFloatingMenu,
			props: { trigger: 'hover', placement: 'right', bare: true },
			slots: {
				default: () => vh('span', 'Hover'),
				popper: () => vh('div', 'Popover'),
			},
		},
		effect: (h) =>
			FloatingMenu(h, {
				props: { trigger: 'hover', placement: 'right', bare: true },
				slots: {
					default: h.span.children('Hover'),
					popper: h.div.children('Popover'),
				},
			}),
		steps: [{ hover: 'span' }, { unhover: 'span' }],
	}))
