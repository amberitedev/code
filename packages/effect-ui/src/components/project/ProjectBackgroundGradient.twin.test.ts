import OldProjectBackgroundGradient from '@modrinth/ui/src/components/project/ProjectBackgroundGradient.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { ProjectBackgroundGradient } from './ProjectBackgroundGradient.ts'

test('a ProjectBackgroundGradient matches the original', () =>
	twin({
		vue: {
			component: OldProjectBackgroundGradient,
			props: { project: { body: '', color: 0x1bd96a } },
		},
		effect: (h) => ProjectBackgroundGradient(h, { project: { body: '', color: 0x1bd96a } }),
	}))
