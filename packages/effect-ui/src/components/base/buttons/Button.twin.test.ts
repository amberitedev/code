import OldButton from '@modrinth/ui/src/components/base/buttons/Button.vue'
import { test } from 'vite-plus/test'

import { twin, type TwinStep } from '../../../testing/twin.ts'
import { Button } from './Button.ts'
import type { ButtonProps } from './types.ts'

const pressed: ReadonlyArray<TwinStep> = [{ hover: 'button' }, { click: 'button' }]

const cases: ReadonlyArray<readonly [ButtonProps, ReadonlyArray<TwinStep>]> = [
	[{}, pressed],
	[{ type: 'colored', color: 'brand' }, pressed],
	[{ type: 'outlined', color: 'red', size: 'sm' }, pressed],
	[{ type: 'quiet', interaction: 'filled', color: 'green', size: 'lg' }, pressed],
	[{ type: 'colored', loading: true }, [{ hover: 'button' }]],
]

for (const [props, steps] of cases) {
	test(`Button ${JSON.stringify(props)} matches the original`, () =>
		twin({
			vue: { component: OldButton, props, slots: { default: 'Save' } },
			effect: (h) => Button(h, props).children('Save'),
			steps,
		}))
}
