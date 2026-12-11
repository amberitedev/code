import OldBackToParentLink from '@modrinth/ui/src/components/base/BackToParentLink.vue'
import { test } from 'vite-plus/test'
import type { App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import { twin } from '../../testing/twin.ts'
import { BackToParentLink } from './BackToParentLink.ts'

const setupRouter = (app: App) => {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
	})
	app.use(router)
	return router.push('/')
}

test('BackToParentLink with an app path matches the original', () =>
	twin({
		vue: {
			component: OldBackToParentLink,
			props: { to: '/hosting/manage/' },
			slots: { default: 'Back to servers' },
			setup: setupRouter,
		},
		effect: (h) =>
			BackToParentLink(h, {
				to: '/hosting/manage/',
				children: ['Back to servers'],
			}),
		steps: [{ hover: 'a' }],
	}))

test('BackToParentLink with an action button matches the original', () =>
	twin({
		vue: {
			component: OldBackToParentLink,
			props: { to: () => {} },
			slots: { default: 'Go back' },
		},
		effect: (h) =>
			BackToParentLink(h, {
				onClick: 'back',
				children: ['Go back'],
			}),
		steps: [{ hover: 'button' }, { click: 'button' }],
	}))

test('BackToParentLink without target renders a span matching the original', () =>
	twin({
		vue: {
			component: OldBackToParentLink,
			props: { to: undefined },
			slots: { default: 'Parent' },
		},
		effect: (h) => BackToParentLink(h, { children: ['Parent'] }),
	}))
