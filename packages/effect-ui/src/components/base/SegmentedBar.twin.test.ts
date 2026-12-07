import OldSegmentedBar from '@modrinth/ui/src/components/base/SegmentedBar.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { type BarSegment, SegmentedBar } from './SegmentedBar.ts'

const segments: ReadonlyArray<BarSegment> = [
	{ id: 'mods', label: 'Mods', value: 3, color: 'bg-blue', display: '3 GiB' },
	{ id: 'worlds', label: 'Worlds', value: 1, color: 'bg-green' },
	{ id: 'empty', label: 'Logs', value: 0, color: 'bg-orange', display: '0 B' },
]

test('a SegmentedBar that fills itself matches the original', () =>
	twin({
		vue: { component: OldSegmentedBar, props: { segments } },
		effect: (h) => SegmentedBar(h, { segments }),
	}))

test('a SegmentedBar with a max and a legend matches the original', () =>
	twin({
		vue: { component: OldSegmentedBar, props: { segments, max: 10, legend: true } },
		effect: (h) => SegmentedBar(h, { segments, max: 10, legend: true }),
	}))
