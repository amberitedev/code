import OldProgressSpinner from '@modrinth/ui/src/components/base/ProgressSpinner.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { ProgressSpinner } from './ProgressSpinner.ts'

test('ProgressSpinner matches the original', () =>
	twin({
		vue: { component: OldProgressSpinner, props: { progress: 3, max: 8 } },
		effect: (h) => ProgressSpinner(h, { progress: 3, max: 8 }),
	}))
