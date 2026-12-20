import type { Instance } from '@amberite/contracts/engine'
import type { Project, ProjectV3, Version } from '@amberite/contracts/modrinth'
import { TrackRows } from '@amberite/ui/components/base/page-header/metadata/index'
import { InnerHtml } from '@amberite/ui/directives/html'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { ProjectPage } from './ProjectPage.ts'

const published = DateTime.makeUnsafe(0)

const project: Project = {
	id: 'sodium',
	projectType: 'mod',
	team: 'team',
	title: 'Sodium',
	description: 'A rendering engine.',
	body: 'Body',
	status: 'approved',
	clientSide: 'required',
	serverSide: 'unsupported',
	categories: ['optimization'],
	additionalCategories: [],
	loaders: ['fabric'],
	gameVersions: ['1.21.1'],
	versions: ['v1'],
	downloads: 10,
	followers: 2,
	license: { id: 'LGPL-3.0-only', name: 'GNU Lesser General Public License v3.0 only' },
	gallery: [],
	published,
	updated: published,
}

const version: Version = {
	id: 'v1',
	projectId: 'sodium',
	authorId: 'author',
	name: 'Sodium 0.8.15',
	versionNumber: 'mc1.21.1-0.8.15-fabric',
	versionType: 'release',
	status: 'listed',
	featured: false,
	changelog: 'Fixes constraints.',
	datePublished: published,
	downloads: 5,
	loaders: ['fabric'],
	gameVersions: ['1.21.1'],
	dependencies: [],
	files: [],
}

const server: ProjectV3 = {
	id: 'aero',
	name: 'Aero SMP',
	status: 'approved',
	minecraftServer: { region: 'EU', languages: ['en'] },
	minecraftJavaServer: {
		address: 'play.example.com',
		content: { kind: 'vanilla', supportedGameVersions: ['1.21.1'] },
		verifiedPlays2w: 12,
		ping: { data: { playersOnline: 21 } },
	},
}

const instance: Instance = {
	id: 'local:survival',
	kind: { _tag: 'Client' },
	path: 'survival',
	installStage: 'installed',
	name: 'Survival',
	iconPath: null,
	iconConfig: null,
	gameVersion: '1.21.1',
	protocolVersion: null,
	loader: 'fabric',
	loaderVersion: null,
	link: null,
	sharedInstance: null,
	quarantined: false,
	launchBlocked: false,
	contentLocked: false,
	updateChannel: 'release',
	created: DateTime.makeUnsafe(0),
	modified: DateTime.makeUnsafe(0),
	lastPlayed: null,
	submittedTimePlayed: 0,
	recentTimePlayed: 0,
	javaPath: null,
	extraLaunchArgs: null,
	customEnvVars: null,
	memory: null,
	forceFullscreen: null,
	gameResolution: null,
	hooks: { preLaunch: null, wrapper: null, postExit: null },
	sandbox: {
		mode: null,
		allowNetwork: null,
		allowDownloads: null,
		allowDocuments: null,
		extraPaths: null,
	},
	visibleTabs: { files: true, worlds: true, screenshots: true },
}

const installRows = Locator.className('page-header-metadata').pipe(
	Locator.inside(Locator.className('z-20')),
)

type Steps = HtmlScene.Steps<typeof ProjectPage>

/** Leaves what a test does not look at waiting, and acknowledges the page's own mounts. */
const quiet = (s: Steps) =>
	s
		.keepPending('instances')
		.keepPending('processes')
		.keepPending('disclosures')
		.keepPending('pings')
		.keepPending('versionsV3')
		.keepPending('settings')
		.keepPending('tags')
		.keepPending('team')
		.expectMount(OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }))
		.expectMount(
			OverlayScrollbarsMount({ fade: true, options: { overflow: { x: 'hidden', y: 'scroll' } } }),
		)
		.expectMount(
			OverlayScrollbarsMount({
				self: true,
				fade: true,
				options: { overflow: { x: 'hidden', y: 'scroll' } },
			}),
		)

const scene = (
	props: Schema.Schema.Type<typeof ProjectPage.props>,
	steps: (scene: Steps) => void,
) =>
	Effect.map(HtmlScene.make(ProjectPage, props), (scene) => steps(scene.shared(I18n, englishIntl)))

it.effect('a version opens its own page under a link back to all versions', () =>
	scene({ id: 'sodium', tab: 'version', versionId: 'v1' }, (s) =>
		quiet(s.keepPending('projectV3').loaded('project', project).loaded('versions', [version]))
			.expectMount(InnerHtml({ html: '<p>Fixes constraints.</p>\n' }))
			.expectMount(TrackRows())
			.expect(HtmlLocator.role('heading', { name: 'mc1.21.1-0.8.15-fabric' }))
			.toExist()
			.expect(Locator.text('All versions'))
			.toExist(),
	),
)

it.effect('a server project shows its live players in the header', () =>
	scene({ id: 'aero', tab: 'description' }, (s) =>
		quiet(
			s
				.keepPending('versions')
				.loaded('project', { ...project, id: 'aero', title: 'Aero SMP' })
				.loaded('projectV3', server),
		)
			.expectMount(InnerHtml({ html: '<p>Body</p>\n' }))
			.expectMount(TrackRows())
			.expect(Locator.text('21 online'))
			.toExist(),
	),
)

it.effect('a project opened for an instance shows the instance above it', () =>
	scene({ id: 'sodium', tab: 'description', instanceId: 'local:survival' }, (s) =>
		quiet(
			s
				.keepPending('versions')
				.keepPending('content')
				.loadedMany('instance', [
					{ args: { where: { _tag: 'Local' }, instanceId: instance.id }, value: instance },
				])
				.loaded('project', project)
				.loaded('projectV3', { id: 'sodium', name: 'Sodium' }),
		)
			.expectMount(InnerHtml({ html: '<p>Body</p>\n' }))
			.expectMount(installRows, TrackRows())
			.expectMount(
				Locator.className('page-header-metadata').pipe(Locator.and(Locator.not(installRows))),
				TrackRows(),
			)
			.expect(HtmlLocator.role('button', { name: 'Back to instance' }))
			.toExist()
			.expect(Locator.text('Survival'))
			.toExist(),
	),
)
