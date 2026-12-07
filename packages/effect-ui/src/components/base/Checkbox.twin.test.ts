import OldCheckbox from '@modrinth/ui/src/components/base/Checkbox.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { Checkbox } from './Checkbox.ts'

test('a labelled Checkbox matches the original when hovered', () =>
	twin({
		vue: { component: OldCheckbox, props: { modelValue: false, label: 'Delete instance' } },
		effect: (h) => Checkbox(h, { value: false, label: 'Delete instance' }),
		steps: [{ hover: 'button' }],
	}))

test('a checked Checkbox matches the original', () =>
	twin({
		vue: { component: OldCheckbox, props: { modelValue: true, label: 'Block user' } },
		effect: (h) => Checkbox(h, { value: true, label: 'Block user' }),
	}))

test('a white Checkbox with content matches the original', () =>
	twin({
		vue: {
			component: OldCheckbox,
			props: {
				modelValue: true,
				description: 'Mods can read your files',
				color: 'white',
				class:
					'w-full !items-start rounded-2xl border !border-solid border-surface-5 !bg-surface-4 !p-3',
			},
			slots: { default: 'Mods can read your files' },
		},
		effect: (h) =>
			Checkbox(h, {
				value: true,
				description: 'Mods can read your files',
				color: 'white',
				children: ['Mods can read your files'],
			}).class(
				'w-full !items-start rounded-2xl border !border-solid border-surface-5 !bg-surface-4 !p-3',
			),
	}))

test('an indeterminate, disabled Checkbox matches the original', () =>
	twin({
		vue: {
			component: OldCheckbox,
			props: { modelValue: false, indeterminate: true, disabled: true, label: 'All' },
		},
		effect: (h) => Checkbox(h, { value: false, indeterminate: true, disabled: true, label: 'All' }),
	}))
