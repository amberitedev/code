import OldProgressBar from '@modrinth/ui/src/components/base/ProgressBar.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { ProgressBar } from './ProgressBar.ts'

test('a plain ProgressBar matches the original', () =>
	twin({
		vue: { component: OldProgressBar, props: { progress: 0.42 } },
		effect: (h) => ProgressBar(h, { progress: 0.42 }),
	}))

test('a labelled full-width ProgressBar matches the original', () =>
	twin({
		vue: {
			component: OldProgressBar,
			props: {
				progress: 0.3,
				gradientBorder: false,
				label: 'Minecraft: Downloading',
				fullWidth: true,
				showProgress: true,
			},
		},
		effect: (h) =>
			ProgressBar(h, {
				progress: 0.3,
				gradientBorder: false,
				label: 'Minecraft: Downloading',
				fullWidth: true,
				showProgress: true,
			}),
	}))

test('a purple ProgressBar out of a max matches the original', () =>
	twin({
		vue: {
			component: OldProgressBar,
			props: { progress: 1200, max: 5000, color: 'purple', fullWidth: true, striped: true },
		},
		effect: (h) =>
			ProgressBar(h, {
				progress: 1200,
				max: 5000,
				color: 'purple',
				fullWidth: true,
				striped: true,
			}),
	}))

test('a waiting ProgressBar matches the original', () =>
	twin({
		vue: { component: OldProgressBar, props: { progress: 0, waiting: true, fullWidth: true } },
		effect: (h) => ProgressBar(h, { progress: 0, waiting: true, fullWidth: true }),
	}))
