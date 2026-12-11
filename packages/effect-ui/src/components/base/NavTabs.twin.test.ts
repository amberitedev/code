import BoxesIconVue from '@modrinth/assets/icons/boxes.svg?component'
import BoxesIcon from '@modrinth/assets/icons/boxes.svg?view'
import GlobeIconVue from '@modrinth/assets/icons/globe.svg?component'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import OldNavTabs from '@modrinth/ui/src/components/base/NavTabs.vue'
import { Effect } from 'effect'
import { test } from 'vite-plus/test'
import type { App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import { twin } from '../../testing/twin.ts'
import { NavTabs, NavTabsNavigate } from './NavTabs.ts'

const page = { render: () => null }

// The old App's instance routes: a layout with an index page and child pages.
const routerAt = (path: string) => (app: App) => {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{
				path: '/instance/:id',
				component: page,
				children: [
					{ path: '', component: page },
					{ path: 'worlds', component: page },
					{ path: 'files', component: page },
					{ path: 'projects/:type', component: page },
				],
			},
		],
	})
	app.use(router)
	return router.push(path)
}

const vueLinks = [
	{ label: 'Content', href: '/instance/abc', icon: BoxesIconVue },
	{ label: 'Files', href: '/instance/abc/files' },
	{ label: 'Worlds', href: '/instance/abc/worlds', icon: GlobeIconVue },
]
const links = [
	{ label: 'Content', href: '/instance/abc', icon: BoxesIcon },
	{ label: 'Files', href: '/instance/abc/files' },
	{ label: 'Worlds', href: '/instance/abc/worlds', icon: GlobeIcon },
]

const navigate = NavTabsNavigate.toLayer(() => Effect.succeed('navigated' as const))

test('NavTabs highlight the page they are on, as the original does', () =>
	twin({
		vue: {
			component: OldNavTabs,
			props: { links: vueLinks },
			setup: routerAt('/instance/abc/worlds'),
		},
		effect: (h) => NavTabs(h, { props: { links, route: '/instance/abc/worlds' } }),
		layer: navigate,
		steps: [{ hover: 'a' }],
	}))

test('NavTabs on a child page of a tab match the original', () =>
	twin({
		vue: {
			component: OldNavTabs,
			props: { links: vueLinks },
			setup: routerAt('/instance/abc/projects/mods'),
		},
		effect: (h) => NavTabs(h, { props: { links, route: '/instance/abc/projects/mods' } }),
		layer: navigate,
	}))

test('NavTabs in local mode match the original', () =>
	twin({
		vue: {
			component: OldNavTabs,
			props: { links: vueLinks, mode: 'local', activeIndex: 1, class: 'mb-2' },
			setup: routerAt('/instance/abc'),
		},
		effect: (h) => NavTabs(h, { props: { links, mode: 'local', activeIndex: 1, class: 'mb-2' } }),
		layer: navigate,
		steps: [{ hover: 'nav > div' }],
	}))

test('NavTabs with one tab show nothing, as the original does', () =>
	twin({
		vue: {
			component: OldNavTabs,
			props: { links: vueLinks.slice(0, 1) },
			setup: routerAt('/instance/abc'),
		},
		effect: (h) => NavTabs(h, { props: { links: links.slice(0, 1), route: '/instance/abc' } }),
		layer: navigate,
	}))
