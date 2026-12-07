import OldProjectCardTitle from '@modrinth/ui/src/components/project/card/ProjectCardTitle.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../../testing/twin.ts'
import { ProjectCardTitle } from './ProjectCardTitle.ts'

test('a ProjectCardTitle matches the original', () =>
	twin({
		vue: { component: OldProjectCardTitle, props: { title: 'Sodium' } },
		effect: (h) => ProjectCardTitle(h, { title: 'Sodium' }),
	}))

test('a compact ProjectCardTitle matches the original', () =>
	twin({
		vue: { component: OldProjectCardTitle, props: { title: 'Sodium', compact: true } },
		effect: (h) => ProjectCardTitle(h, { title: 'Sodium', compact: true }),
		width: 400,
	}))
