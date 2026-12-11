import OldBulletDivider from '@modrinth/ui/src/components/base/BulletDivider.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { BulletDivider } from './BulletDivider.ts'

test('BulletDivider matches the original', () =>
	twin({ vue: { component: OldBulletDivider }, effect: (h) => BulletDivider(h) }))
