import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
import { onCore } from '../playing/testInstance.ts'
import { BreadcrumbsNoDeps } from './Breadcrumbs.ts'

it.effect('a version opened from an instance trails back through its instance and project', () =>
	Effect.map(
		HtmlScene.make(BreadcrumbsNoDeps, {
			route: {
				_tag: 'Version',
				params: { id: 'sodium', version: 'v1' },
				search: { i: 'survival' },
			},
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.expect(HtmlLocator.role('link'))
				.toHaveCount(2)
				.expect(Locator.attr('href', '/instance/survival'))
				.toExist()
				.expect(Locator.attr('href', '/project/sodium?i=survival'))
				.toExist()
				.expect(Locator.attr('aria-current', 'page'))
				.toHaveText('Version')
				// The names load on their own; the trail stands without them.
				.keepPending('instance')
				.keepPending('project')
				.keepPending('version'),
	),
)

it.effect('Browse opened for a server trails back through the servers and that one', () =>
	Effect.map(
		HtmlScene.make(BreadcrumbsNoDeps, {
			route: {
				_tag: 'Browse',
				params: { projectType: 'modpack' },
				search: { i: 'survival', core: 'home', from: 'onboarding' },
			},
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('cores', [
					{
						id: 'home',
						name: 'Home',
						version: null,
						address: 'home',
						publicAddress: null,
						certFingerprint: null,
						created: '',
						lastSeen: '',
					},
				])
				.loadedMany('servers', [{ args: { coreId: 'home' }, value: [onCore('survival').server] }])
				.expect(Locator.attr('href', '/hosting/manage'))
				.toExist()
				.expect(Locator.attr('href', '/hosting/manage/survival'))
				.toHaveText('survival')
				.expect(Locator.attr('aria-current', 'page'))
				.toHaveText('Discover modpacks'),
	),
)
