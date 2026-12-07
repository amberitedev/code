import OldTagIcon from '@modrinth/ui/src/components/base/TagIcon.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { TagIcon } from './TagIcon.ts'

const cases = [
	{ name: 'a loader', props: { tag: 'Fabric' } },
	{ name: 'a category', props: { tag: 'adventure' } },
	{ name: 'a loader by type', props: { tag: 'paper', enforceType: 'loader' } },
	{ name: 'a category by type', props: { tag: 'technology', enforceType: 'category' } },
] as const

for (const { name, props } of cases) {
	test(`a TagIcon for ${name} matches the original`, () =>
		twin({
			vue: { component: OldTagIcon, props },
			// An unknown tag draws nothing, which a twin can't hold: the span would show the miss.
			effect: (h) => TagIcon(h, props) ?? h.span,
		}))
}
