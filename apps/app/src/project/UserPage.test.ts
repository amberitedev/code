import type { Project, User } from '@amberite/contracts/modrinth'
import { TrackRows } from '@amberite/ui/components/base/page-header/metadata/index'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { englishIntl } from '../i18n.ts'
import { CreateNewInstance, NewInstance } from '../shell/new-instance.ts'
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

const profile = (projects: ReadonlyArray<Project>, projectType?: string) =>
	Effect.map(HtmlScene.make(UserPage, { user: 'steve', projectType }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.shared(NewInstance, {
				tab: null,
				run: 0,
				duplicate: null,
				unknownPack: null,
				warning: false,
				installingServers: [],
				startingModpacks: [],
			})
			.loaded('user', steve)
			.loaded('projects', projects)
			.loaded('organizations', [])
			.loaded('collections', [])
			.expectMount(OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }))
			.expectMount(TrackRows())
			.expectMount(IntoSidebar()),
	)

it.effect('plugins, which Modrinth calls mods, have a tab of their own', () =>
	Effect.map(
		profile(
			[project('sodium', 'mod'), { ...project('via', 'mod'), loaders: ['paper', 'fabric'] }],
			'plugins',
		),
		(scene) =>
			scene.expect(Locator.text('via')).toExist().expect(Locator.text('sodium')).toBeAbsent(),
	),
)

it.effect("a modpack's Install makes an instance of it", () =>
	Effect.map(profile([project('fabulous', 'modpack')]), (scene) =>
		scene
			.click(HtmlLocator.role('button', { name: 'Install' }))
			.sent(
				NewInstance,
				CreateNewInstance({ request: { _tag: 'Modpack', projectId: 'fabulous' } }),
			),
	),
)
