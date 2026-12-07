import OldSegmentedControl from '@modrinth/ui/src/components/base/SegmentedControl.vue'
import { test } from 'vite-plus/test'

import { twin, type TwinOptions } from '../../testing/twin.ts'
import { SegmentedControl } from './SegmentedControl.ts'

// The root's `v-bind()` CSS variables are named by the build: `--2537d0a8-leftDelay` in the dev
// build the twin compiles, `--v1e54021c` in the old App's build, which the port copies. That one
// attribute may differ. The indicator is measured and animated frames after mounting, while the
// twin switches each side's styles on and off, so its place and transition are left to parity.
const twinAcrossBuilds = (options: TwinOptions) =>
	twin(options).catch((error: unknown) => {
		const lines = String(error instanceof Error ? error.message : error)
			.split('\n')
			.slice(1)
			.map((line) => line.trim())
		let node = ''
		for (const line of lines) {
			if (line.startsWith('/')) node = line
			else if (line.startsWith('|') || line.startsWith('at ') || line === '') continue
			else if (node.startsWith('/div[1]/div[1] <div class="indicator')) continue
			else if (
				node.startsWith('/div[1] <div') &&
				line.startsWith('attribute style: vue "--2537d0a8-leftDelay')
			)
				continue
			else throw error
		}
	})

test('SegmentedControl matches the original', () =>
	twinAcrossBuilds({
		vue: {
			component: OldSegmentedControl,
			props: { items: ['Day', 'Week', 'Month'], modelValue: 'Week', ariaLabel: 'Range' },
		},
		effect: (h) =>
			SegmentedControl(h, {
				props: { items: ['Day', 'Week', 'Month'], selected: 1, ariaLabel: 'Range' },
			}),
		steps: [{ hover: 'button' }],
	}))

test('a full-width neutral SegmentedControl matches the original', () =>
	twinAcrossBuilds({
		vue: {
			component: OldSegmentedControl,
			props: {
				items: ['On', 'Off'],
				modelValue: 'Off',
				neutralItems: ['Off'],
				ariaLabel: 'Power',
				fullWidth: true,
			},
		},
		effect: (h) =>
			SegmentedControl(h, {
				props: {
					items: ['On', 'Off'],
					selected: 1,
					neutralItems: [1],
					ariaLabel: 'Power',
					fullWidth: true,
				},
			}),
	}))
