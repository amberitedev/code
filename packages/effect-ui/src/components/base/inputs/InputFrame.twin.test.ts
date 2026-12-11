import OldInputFrame from '@modrinth/ui/src/components/base/inputs/InputFrame.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../../testing/twin.ts'
import { InputFrame } from './InputFrame.ts'

test('standard InputFrame with leading, input and trailing matches the original', () =>
	twin({
		vue: {
			component: OldInputFrame,
			props: { class: 'w-full' },
			slots: {
				leading: () => vh('span', 'L'),
				default: () => vh('input', { type: 'text', class: 'w-full bg-transparent' }),
				trailing: () => vh('span', 'R'),
			},
		},
		effect: (h) =>
			InputFrame(h, {
				leading: [h.span.children('L')],
				children: [h.input.attr('type', 'text').class('w-full bg-transparent')],
				trailing: [h.span.children('R')],
			}).class('w-full'),
	}))

test('invalid disabled small InputFrame matches the original', () =>
	twin({
		vue: {
			component: OldInputFrame,
			props: { size: 'small', invalid: true, disabled: true },
			slots: { default: 'Field' },
		},
		effect: (h) =>
			InputFrame(h, {
				size: 'small',
				invalid: true,
				disabled: true,
				children: ['Field'],
			}),
	}))

test('multiline transparent InputFrame matches the original', () =>
	twin({
		vue: {
			component: OldInputFrame,
			props: { multiline: true, appearance: 'transparent' },
			slots: { default: 'Notes' },
		},
		effect: (h) =>
			InputFrame(h, {
				multiline: true,
				appearance: 'transparent',
				children: ['Notes'],
			}),
	}))

test('large InputFrame matches the original', () =>
	twin({
		vue: {
			component: OldInputFrame,
			props: { size: 'large' },
			slots: { default: 'Large' },
		},
		effect: (h) => InputFrame(h, { size: 'large', children: ['Large'] }),
	}))
