import OldLoadingBar from '@modrinth/ui/src/components/base/LoadingBar.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { LoadingBar } from './LoadingBar.ts'

test('an idle LoadingBar matches the original', () =>
	twin({
		vue: { component: OldLoadingBar },
		effect: (h) => LoadingBar(h, { active: false }),
	}))

test('a LoadingBar placed in its container matches the original', () =>
	twin({
		vue: {
			component: OldLoadingBar,
			props: { position: 'absolute', height: 4, offsetTop: '12px', duration: 400 },
		},
		effect: (h) =>
			LoadingBar(h, {
				active: false,
				position: 'absolute',
				height: 4,
				offsetTop: '12px',
				duration: 400,
			}),
	}))
