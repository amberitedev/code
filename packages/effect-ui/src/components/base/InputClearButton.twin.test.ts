import OldInputClearButton from '@modrinth/ui/src/components/base/inputs/InputClearButton.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { InputClearButton } from './inputs/InputClearButton.ts'

test('InputClearButton matches the original when hovered', () =>
	twin({
		vue: { component: OldInputClearButton },
		effect: (h) => InputClearButton(h),
		steps: [{ hover: 'button' }],
	}))

test('a disabled, labelled InputClearButton matches the original', () =>
	twin({
		vue: { component: OldInputClearButton, props: { disabled: true, label: 'Clear search' } },
		effect: (h) => InputClearButton(h, { disabled: true, label: 'Clear search' }),
	}))
