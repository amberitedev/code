import { Effect } from 'effect'
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'
import type { App } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

import { AddNotification, type NotificationInput } from '../../../providers/web-notifications.ts'
import { twin } from '../../../testing/twin.ts'
import OldServerSubdomainLabel from './OldServerSubdomainLabel.vue'
import { ServerSubdomainLabel } from './ServerSubdomainLabel.ts'

const installRouter = async (app: App) => {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [{ path: '/hosting/manage/:id', component: { render: () => null } }],
	})
	await router.push('/hosting/manage/srv-route')
	await router.isReady()
	app.use(router)
}

beforeEach(() => {
	localStorage.clear()
})

afterEach(() => {
	vi.restoreAllMocks()
})

test('ServerSubdomainLabel matches the original and emits a copy notification on click', async () => {
	const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
	const notifications: NotificationInput[] = []
	const layer = AddNotification.toLayer((input) =>
		Effect.sync(() => {
			notifications.push(input)
		}),
	)

	await twin({
		vue: {
			component: OldServerSubdomainLabel,
			props: { subdomain: 'amberite', serverId: 'srv-1' },
			setup: installRouter,
		},
		effect: (h) => ServerSubdomainLabel(h, { props: { subdomain: 'amberite', serverId: 'srv-1' } }),
		layer,
		steps: [{ hover: '[data-subdomain-label]' }, { click: '[data-subdomain-label] > div > div' }],
	})

	expect(writeText).toHaveBeenCalledWith('amberite.modrinth.gg')
	expect(notifications).toEqual([
		{
			title: 'Custom URL copied',
			text: "Your server's URL has been copied to your clipboard.",
			type: 'success',
		},
	])
})

test('ServerSubdomainLabel without separator matches the original', () =>
	twin({
		vue: {
			component: OldServerSubdomainLabel,
			props: { subdomain: 'amberite', serverId: 'srv-2', noSeparator: true },
			setup: installRouter,
		},
		effect: (h) =>
			ServerSubdomainLabel(h, {
				props: { subdomain: 'amberite', serverId: 'srv-2', noSeparator: true },
			}),
		layer: AddNotification.toLayer(() => Effect.void),
	}))

test('ServerSubdomainLabel hides when preference hideSubdomainLabel is true', () => {
	localStorage.setItem(
		'pyro-server-srv-hidden-preferences',
		JSON.stringify({
			hideSubdomainLabel: true,
			ramAsNumber: false,
			warnOnIncompatibleContent: true,
		}),
	)

	return twin({
		vue: {
			component: OldServerSubdomainLabel,
			props: { subdomain: 'amberite', serverId: 'srv-hidden' },
			setup: installRouter,
		},
		effect: (h) =>
			ServerSubdomainLabel(h, { props: { subdomain: 'amberite', serverId: 'srv-hidden' } }),
		layer: AddNotification.toLayer(() => Effect.void),
	})
})
