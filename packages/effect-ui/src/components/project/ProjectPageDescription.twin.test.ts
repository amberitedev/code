import OldProjectPageDescription from '@modrinth/ui/src/components/project/ProjectPageDescription.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { ProjectPageDescription } from './ProjectPageDescription.ts'

test('a ProjectPageDescription matches the original', () =>
	twin({
		vue: {
			component: OldProjectPageDescription,
			props: { description: '# Sodium\n\nA **fast** renderer.' },
		},
		// What `renderHighlightedString` makes of that description.
		effect: (h) =>
			ProjectPageDescription(h, {
				html: '<h1>Sodium</h1>\n<p>A <strong>fast</strong> renderer.</p>\n',
			}),
	}))
