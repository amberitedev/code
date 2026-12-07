import DatabaseIcon from '@modrinth/assets/icons/database.svg?component'
import DatabaseIconView from '@modrinth/assets/icons/database.svg?view'
import OldServerStatCard from '@modrinth/ui/src/components/servers/ServerStatCard.vue'
import { test } from 'vite-plus/test'
import { h as vh } from 'vue'

import { twin } from '../../testing/twin.ts'
import { ServerStatCard } from './ServerStatCard.ts'

test('a ServerStatCard with a value and a secondary matches the original', () =>
	twin({
		vue: {
			component: OldServerStatCard,
			props: { title: 'Backups', icon: DatabaseIcon, value: '3', secondary: 'of 5' },
			slots: { default: () => vh('p', 'Last one today') },
		},
		effect: (h) =>
			ServerStatCard(h, {
				title: 'Backups',
				icon: DatabaseIconView,
				value: '3',
				secondary: 'of 5',
				children: [h.p('Last one today')],
			}),
		width: 300,
	}))

test('a ServerStatCard with its own value and background matches the original', () =>
	twin({
		vue: {
			component: OldServerStatCard,
			props: { title: 'Storage', icon: DatabaseIcon },
			slots: {
				value: () => vh('span', '2 GiB'),
				background: () => vh('div', { class: 'absolute inset-0 bg-brand-highlight' }),
			},
		},
		effect: (h) =>
			ServerStatCard(h, {
				title: 'Storage',
				icon: DatabaseIconView,
				valueContent: h.span('2 GiB'),
				background: h.div.class('absolute inset-0 bg-brand-highlight'),
			}),
		width: 180,
	}))
