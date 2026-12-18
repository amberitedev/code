import { I18n } from '@amberite/effect-ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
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
