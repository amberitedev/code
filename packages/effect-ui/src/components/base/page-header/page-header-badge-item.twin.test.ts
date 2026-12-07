import OldGlobeIcon from '@modrinth/assets/icons/globe.svg?component'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import OldPageHeaderBadgeItem from '@modrinth/ui/src/components/base/page-header/page-header-badge-item.vue'
import { test } from 'vite-plus/test'
import type { App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import { twin } from '../../../testing/twin.ts'
import { PageHeaderBadgeItem } from './page-header-badge-item.ts'

const setupRouter = (app: App) => {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
	})
	app.use(router)
	return router.push('/')
}

test('static PageHeaderBadgeItem with icon and tooltip matches the original', () =>
	twin({
		vue: {
			component: OldPageHeaderBadgeItem,
			props: { icon: OldGlobeIcon, tooltip: 'Public server' },
			slots: { default: 'Public' },
		},
		effect: (h) =>
			PageHeaderBadgeItem(h, {
				icon: GlobeIcon,
				tooltip: 'Public server',
				children: ['Public'],
			}),
	}))

test('link PageHeaderBadgeItem matches the original', () =>
	twin({
		vue: {
			component: OldPageHeaderBadgeItem,
			props: { to: '/hosting/manage/', icon: OldGlobeIcon },
			slots: { default: 'Hosted' },
			setup: setupRouter,
		},
		effect: (h) =>
			PageHeaderBadgeItem(h, {
				to: '/hosting/manage/',
				icon: GlobeIcon,
				children: ['Hosted'],
			}),
		steps: [{ hover: 'a' }],
	}))

test('action and disabled PageHeaderBadgeItem match the original', () =>
	twin({
		vue: {
			component: OldPageHeaderBadgeItem,
			props: { action: () => {}, disabled: true },
			slots: { default: 'Draft' },
		},
		effect: (h) =>
			PageHeaderBadgeItem(h, {
				action: 'draft',
				disabled: true,
				children: ['Draft'],
			}),
	}))
