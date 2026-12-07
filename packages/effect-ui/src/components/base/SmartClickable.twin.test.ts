import OldSmartClickable from '@modrinth/ui/src/components/base/SmartClickable.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { SmartClickable } from './SmartClickable.ts'

const card = 'flex gap-2 rounded-xl bg-surface-3 p-3 smart-clickable:highlight-on-hover'

test('a SmartClickable with a link matches the original', () =>
	twin({
		vue: {
			component: OldSmartClickable,
			props: { class: '[--active-scale:0.99]' },
			slots: {
				clickable: () => vh('a', { href: '#world', class: 'no-click-animation' }),
				default: () =>
					vh('div', { class: card }, [
						vh('span', { class: 'smart-clickable:underline-on-hover' }, 'Survival world'),
					]),
			},
		},
		effect: (h) =>
			SmartClickable(h, {
				class: '[--active-scale:0.99]',
				clickable: h.a.attr('href', '#world').class('no-click-animation'),
				children: [
					h.div
						.class(card)
						.children(
							h.span.class('smart-clickable:underline-on-hover').children('Survival world'),
						),
				],
			}),
		steps: [{ hover: 'a' }, { unhover: 'a' }],
	}))

test('a disabled SmartClickable without a link matches the original', () =>
	twin({
		vue: {
			component: OldSmartClickable,
			props: { disabled: true, class: 'w-full' },
			slots: { default: 'Locked' },
		},
		effect: (h) => SmartClickable(h, { disabled: true, class: 'w-full', children: ['Locked'] }),
	}))
