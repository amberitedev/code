import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import type { Instance } from '@amberite/contracts/engine'
import { I18n, ProvideI18n } from '@amberite/ui/providers/i18n'
import { expect, it } from '@effect/vitest'
import { FileUrls } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay, HtmlScene } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
import { instance, onCore } from '../playing/testInstance.ts'
import type { AppRoute } from '../routes.ts'
import { Breadcrumbs, BreadcrumbsNoDeps, follow, ScrollTrail } from './Breadcrumbs.ts'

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
				.keepPending('instances')
				.keepPending('project')
				.keepPending('version'),
	),
)

const linkedInstance = {
	id: 'lifesteal',
	name: 'lifesteal',
	state: 'upToDate',
	error: null,
	sharedInstanceId: null,
	version: null,
} as const

it.effect('Browse opened for a server trails back through its instance and that server', () =>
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
				.loadedMany('servers', [
					{ args: { coreId: 'home' }, value: [onCore('survival', { linkedInstance }).server] },
				])
				.loaded('instances', [instance('lifesteal')])
				.expect(Locator.attr('href', '/instance/lifesteal/overview'))
				.toHaveText('lifesteal')
				.expect(Locator.attr('href', '/hosting/manage/survival'))
				.toHaveText('survival')
				.expect(Locator.attr('aria-current', 'page'))
				.toHaveText('Discover modpacks'),
	),
)

it.effect('an instance opened before the list has it is named once the list does', () =>
	Effect.gen(function* () {
		const lists = yield* Queue.unbounded<ReadonlyArray<Instance>>()
		const Host = Html.component({
			name: 'Host',
			model: Schema.Null,
			message: UiSchema.TaggedEnum({}),
		})
			.make({
				init: () => null,
				update: ($) => $.model,
				view: (h) =>
					ProvideI18n(h, {
						props: { intl: englishIntl },
						view: () =>
							Breadcrumbs(h, {
								props: {
									route: { _tag: 'InstanceShare', params: { id: 'survival' }, search: {} },
								},
							}),
					}),
			})
			.pipe(
				Component.provide(
					Layer.mergeAll(
						Layer.mock(Engine)({
							WatchInstances: (() =>
								Stream.fromQueue(lists)) as Engine['Service']['WatchInstances'],
						}),
						Layer.mock(Cores)({}),
						Layer.mock(Desktop)({}),
						Layer.mock(Backend)({}),
						Layer.succeed(Modrinth, {} as Modrinth['Service']),
						Layer.succeed(FileUrls.FileUrls)({ url: (path) => path }),
					),
				),
			)
		const play = yield* HtmlPlay.make(Host, {})
		const page = Locator.attr('aria-current', 'page')
		yield* Queue.offer(lists, [])
		yield* play.expect(page).toHaveText('Loading...')
		yield* Queue.offer(lists, [instance('survival')])
		yield* play.expect(page).toHaveText('survival')
	}).pipe(Effect.provide([TestHost.layer(), Reactivity.layer])),
)
