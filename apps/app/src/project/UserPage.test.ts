import type { Project, User } from '@amberite/contracts/modrinth'
import { TrackRows } from '@amberite/ui/components/base/page-header/metadata/index'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { englishIntl } from '../i18n.ts'
import { IntoSidebar } from '../shell/sidebar.ts'
import { UserPage } from './UserPage.ts'

const created = DateTime.makeUnsafe(0)
const steve: User = { id: 'steve-id', username: 'steve', role: 'developer', created }

const project = (id: string, projectType: Project['projectType']): Project => ({
	id,
	projectType,
	team: 'team',
	title: id,
	description: 'A project.',
	body: 'Body',
	status: 'approved',
	clientSide: 'required',
	serverSide: 'optional',
	categories: [],
	additionalCategories: [],
	loaders: ['fabric'],
	gameVersions: ['1.21.1'],
	versions: [],
	downloads: 1,
	followers: 1,
	license: { id: 'MIT', name: 'MIT License' },
	gallery: [],
	published: created,
	updated: created,
})

it.effect('a user with several project types opens without one picked', () =>
	Effect.map(HtmlScene.make(UserPage, { user: 'steve' }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('user', steve)
			.loaded('projects', [project('sodium', 'mod'), project('fabulous', 'modpack')])
			.keepPending('organizations')
			.keepPending('collections')
			.keepPending('accounts')
			.keepPending('friends')
			.expectMount(OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }))
			.expectMount(TrackRows())
			.expectMount(IntoSidebar())
			.expect(HtmlLocator.role('heading', { name: 'steve' }))
			.toExist(),
	),
)
