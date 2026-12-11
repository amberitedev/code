import OldProjectCardList from '@modrinth/ui/src/components/project/ProjectCardList.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { ProjectCardList } from './ProjectCardList.ts'

for (const layout of ['list', 'grid'] as const) {
	test(`a ProjectCardList as a ${layout} matches the original`, () =>
		twin({
			vue: {
				component: OldProjectCardList,
				props: { layout },
				slots: { default: () => [vh('div', 'One'), vh('div', 'Two')] },
			},
			effect: (h) => ProjectCardList(h, { layout }).children(h.div('One'), h.div('Two')),
		}))
}
