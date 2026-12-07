import OldProjectCardAuthor from '@modrinth/ui/src/components/project/card/ProjectCardAuthor.vue'
import { test } from 'vite-plus/test'
import type { App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import { twin } from '../../../testing/twin.ts'
import { ProjectCardAuthor } from './ProjectCardAuthor.ts'

const setupRouter = (app: App) => {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
	})
	app.use(router)
	return router.push('/')
}

test('ProjectCardAuthor with internal link matches the original', () =>
	twin({
		vue: {
			component: OldProjectCardAuthor,
			props: { author: { name: 'jellysquid3', link: '/user/jellysquid3' } },
			setup: setupRouter,
		},
		effect: (h) =>
			ProjectCardAuthor(h, {
				author: { name: 'jellysquid3', link: '/user/jellysquid3' },
			}),
		steps: [{ hover: 'a' }],
	}))

test('ProjectCardAuthor with external link shows ExternalIcon matching the original', () =>
	twin({
		vue: {
			component: OldProjectCardAuthor,
			props: { author: { name: 'External', link: 'https://modrinth.com/user/test' } },
		},
		effect: (h) =>
			ProjectCardAuthor(h, {
				author: { name: 'External', link: 'https://modrinth.com/user/test' },
			}),
	}))

test('ProjectCardAuthor without link matches the original', () =>
	twin({
		vue: {
			component: OldProjectCardAuthor,
			props: { author: { name: 'LocalAuthor' } },
		},
		effect: (h) => ProjectCardAuthor(h, { author: { name: 'LocalAuthor' } }),
	}))
