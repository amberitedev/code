import OldDownloadIcon from '@modrinth/assets/icons/download.svg?component'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import OldPageHeaderMetadataItem from '@modrinth/ui/src/components/base/page-header/metadata/page-header-metadata-item.vue'
import { test } from 'vite-plus/test'
import type { App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import { twin } from '../../../../testing/twin.ts'
import { PageHeaderMetadataItem } from './page-header-metadata-item.ts'

const setupRouter = (app: App) => {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
	})
	app.use(router)
	return router.push('/')
}

test('static PageHeaderMetadataItem with icon matches the original', () =>
	twin({
		vue: {
			component: OldPageHeaderMetadataItem,
			props: { icon: OldDownloadIcon, tooltip: 'Total downloads' },
			slots: { default: '1.2M downloads' },
		},
		effect: (h) =>
			PageHeaderMetadataItem(h, {
				icon: DownloadIcon,
				tooltip: 'Total downloads',
				children: ['1.2M downloads'],
			}),
	}))

test('link PageHeaderMetadataItem matches the original', () =>
	twin({
		vue: {
			component: OldPageHeaderMetadataItem,
			props: { icon: OldDownloadIcon, to: '/project/sodium', ariaLabel: 'Open Sodium' },
			slots: { default: 'Sodium' },
			setup: setupRouter,
		},
		effect: (h) =>
			PageHeaderMetadataItem(h, {
				icon: DownloadIcon,
				to: '/project/sodium',
				ariaLabel: 'Open Sodium',
				children: ['Sodium'],
			}),
		steps: [{ hover: 'a' }],
	}))

test('button and disabled PageHeaderMetadataItem match the original', () =>
	twin({
		vue: {
			component: OldPageHeaderMetadataItem,
			props: { action: () => {}, disabled: true },
			slots: { default: 'Copy ID' },
		},
		effect: (h) =>
			PageHeaderMetadataItem(h, {
				action: 'copy',
				disabled: true,
				children: ['Copy ID'],
			}),
	}))
