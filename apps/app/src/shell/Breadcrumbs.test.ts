import { I18n } from '@amberite/ui/providers/i18n'
import { expect, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
import { onCore } from '../playing/testInstance.ts'
import type { AppRoute } from '../routes.ts'
import { BreadcrumbsNoDeps, follow, ScrollTrail } from './Breadcrumbs.ts'

type Page = typeof AppRoute.Type

const discover: Page = { _tag: 'Browse', params: { projectType: 'mod' }, search: { f: ['fabric'] } }
const project = (id: string): Page => ({ _tag: 'Description', params: { id }, search: {} })
const author: Page = { _tag: 'User', params: { user: 'jellysquid3' }, search: {} }

it('a page goes under the ones it was opened from, and takes back its place', () => {
	const opened = [project('sodium'), author].reduce(follow, follow([], discover))
	expect(opened).toEqual([discover, project('sodium'), author])
	expect(follow(opened, project('lithium'))).toEqual([discover, project('lithium')])
	expect(follow(opened, discover)).toEqual([discover])
})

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
				.mounted(ScrollTrail, false)
				.expect(HtmlLocator.role('link'))
				.toHaveCount(2)
				.expect(Locator.attr('href', '/instance/survival'))
				.toExist()
				.expect(Locator.attr('href', '/project/sodium/versions?i=survival'))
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
				.mounted(ScrollTrail, false)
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
