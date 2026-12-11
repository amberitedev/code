import OldToggle from '@modrinth/ui/src/components/base/Toggle.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { Toggle } from './Toggle.ts'

const variants = [
	{ name: 'off', props: { modelValue: false } },
	{ name: 'on', props: { modelValue: true } },
	{ name: 'small and on', props: { modelValue: true, small: true } },
	{ name: 'disabled', props: { modelValue: true, disabled: true } },
	{ name: 'indeterminate', props: { indeterminate: true } },
	{ name: 'with an id', props: { modelValue: false, id: 'auto-start' } },
] as const

for (const { name, props } of variants) {
	test(`a Toggle ${name} matches the original`, () =>
		twin({
			vue: { component: OldToggle, props },
			effect: (h) =>
				Toggle(h, {
					value: 'modelValue' in props ? props.modelValue : undefined,
					id: 'id' in props ? props.id : undefined,
					small: 'small' in props && props.small,
					disabled: 'disabled' in props && props.disabled,
					indeterminate: 'indeterminate' in props && props.indeterminate,
				}),
			steps: [{ hover: 'button' }],
		}))
}
