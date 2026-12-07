import OldNormalPage from '@modrinth/ui/src/components/page/NormalPage.vue'
import { test } from 'vite-plus/test'
import { type App, ref } from 'vue'

import { twin } from '../../testing/twin.ts'
import { NormalPage } from './NormalPage.ts'

const pageContext = (hierarchicalSidebarAvailable: boolean) => ({
	setup: (app: App) =>
		app.provide(Symbol.for('modrinth:pageContext'), {
			hierarchicalSidebarAvailable: ref(hierarchicalSidebarAvailable),
		}),
})

test('a NormalPage with a sidebar on the left matches the original', () =>
	twin({
		vue: {
			component: OldNormalPage,
			props: { sidebar: 'left' },
			slots: { header: 'Profile', default: 'Projects', sidebar: 'About' },
			...pageContext(false),
		},
		effect: (h) =>
			NormalPage(h, {
				sidebar: 'left',
				hierarchicalSidebarAvailable: false,
				header: ['Profile'],
				children: ['Projects'],
				sidebarContent: ['About'],
			}),
		width: 1100,
	}))

test('a full-width NormalPage without a sidebar matches the original', () =>
	twin({
		vue: {
			component: OldNormalPage,
			props: { fullWidth: true },
			slots: { header: 'Profile', default: 'Projects' },
			...pageContext(true),
		},
		effect: (h) => NormalPage(h, { fullWidth: true, header: ['Profile'], children: ['Projects'] }),
	}))
