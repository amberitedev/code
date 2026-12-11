import OldFilterPills from '@modrinth/ui/src/components/base/FilterPills.vue'
import { test } from 'vite-plus/test'

import { twin } from '../../testing/twin.ts'
import { FilterPills } from './FilterPills.ts'

const options = [
	{ id: 'singleplayer', label: 'Singleplayer' },
	{ id: 'server', label: 'Servers' },
]

test('FilterPills with nothing picked matches the original when a pill is hovered', () =>
	twin({
		vue: { component: OldFilterPills, props: { modelValue: [], options } },
		effect: (h) => FilterPills(h, { value: [], options }),
		steps: [{ hover: 'button:nth-of-type(2)' }],
	}))

test('FilterPills with a pick and a custom All label match the original', () =>
	twin({
		vue: {
			component: OldFilterPills,
			props: { modelValue: ['server'], options },
			slots: { all: 'All types' },
		},
		effect: (h) => FilterPills(h, { value: ['server'], options, all: 'All types' }),
	}))
