import OldLoadingIndicator from '@modrinth/ui/src/components/base/LoadingIndicator.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { LoadingIndicator } from './LoadingIndicator.ts'

test('LoadingIndicator matches the original', () =>
	twin({ vue: { component: OldLoadingIndicator }, effect: (h) => LoadingIndicator(h) }))
