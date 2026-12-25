import type { ContentRow, Instance } from '@amberite/contracts/engine'
import type { Project, ProjectV3, Version } from '@amberite/contracts/modrinth'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { TrackRows } from '@amberite/ui/components/base/page-header/metadata/index'
import { AnimateWidth } from '@amberite/ui/composables/animated-size'
import { InnerHtml } from '@amberite/ui/directives/html'
import { I18n } from '@amberite/ui/providers/i18n'
import { expect, it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Router } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { BrowseHeader } from '../browse/BrowseHeader.ts'
import {
	ChooseVersionModal,
	ChooseVersionModalEvents,
	InstallVersionAlone,
} from '../browse/ChooseVersionModal.ts'
import { SwitchVersion } from '../content/components/SwitchVersionModal.ts'
import {
	InstallToPlayModal,
	InstallToPlayModalEvents,
} from '../content/components/InstallToPlayModal.ts'
import { englishIntl } from '../i18n.ts'
import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { ProjectPage } from './ProjectPage.ts'
import { IntoSidebar } from '../shell/sidebar.ts'
import { CreateNewInstance, InstallServer, NewInstance } from '../shell/new-instance.ts'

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

type Steps = HtmlScene.Steps<typeof ProjectPage>

/** Leaves what a test does not look at waiting, and acknowledges the page's own mounts. */
const quiet = (s: Steps) =>
	s
		.keepPending('instances')
		.keepPending('processes')
		.keepPending('disclosures')
		.keepPending('pings')
		.keepPending('settings')
		.keepPending('tags')
		.keepPending('team')
		.expectMount(OverlayScrollbarsMount({ self: true, options: { overflow: { x: 'hidden' } } }))
		.expectMount(IntoSidebar())

const scene = (
	props: Schema.Schema.Type<typeof ProjectPage.props>,
	steps: (scene: Steps) => void,
) =>
	Effect.map(HtmlScene.make(ProjectPage, props), (scene) =>
		steps(
			scene.shared(I18n, englishIntl).shared(NewInstance, {
				tab: null,
				run: 0,
				duplicate: null,
				unknownPack: null,
				warning: false,
				installingServers: [],
				startingModpacks: [],
			}),
		),
	)

it.effect('a version opens its own page under a link back to all versions', () =>
	scene({ id: 'sodium', tab: 'version', versionId: 'v1' }, (s) =>
		quiet(s.keepPending('projectV3').loaded('project', project).loaded('versions', [version]))
			.keepPending('versionsV3')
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

it.effect('playing a modpack server no instance has asks before it installs', () =>
	scene({ id: 'aero', tab: 'description' }, (s) => {
		const content = { kind: 'modpack' as const, projectId: 'pack', versionId: 'v1' }
		const address = 'play.example.com'
		quiet(
			s
				.keepPending('versions')
				.loaded('project', { ...project, id: 'aero', title: 'Aero SMP' })
				.loaded('projectV3', { ...server, minecraftJavaServer: { address, content } }),
		)
			.keepPending('modpackVersion')
			.keepPending('modpackProject')
			.expectMount(InnerHtml({ html: '<p>Body</p>\n' }))
			.expectMount(TrackRows())
			.click(HtmlLocator.role('button', { name: 'Play' }))
			.expectNone()
			.childEmit(InstallToPlayModal, 'install-to-play', InstallToPlayModalEvents.Install())
			.sent(
				NewInstance,
				InstallServer({
					server: { projectId: 'aero', name: 'Aero SMP', iconUrl: null, address, content },
				}),
			)
			.childEmit(InstallToPlayModal, 'install-to-play', InstallToPlayModalEvents.Closed())
	}),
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
			.expectMount(TrackRows())
			.expect(
				Locator.make('the header of the instance', (root) =>
					propsOf(root, 'install-header') === undefined ? [] : [root],
				),
			)
			.toExist(),
	),
)

const installedFile: ContentRow = {
	path: 'mods/sodium.jar',
	file_name: 'sodium.jar',
	hash: 'hash',
	size: 1,
	enabled: true,
	locked: false,
	project_type: 'mod',
	project_id: 'sodium',
	version_id: 'v1',
	update_version_id: null,
	modified: null,
	source_kind: 'local',
	embedded_metadata: null,
}

/** What the page hands the child component keyed `key`, as the page draws it. */
const propsOf = (node: unknown, key: string): unknown => {
	if (typeof node !== 'object' || node === null) return undefined
	if ('_tag' in node && node._tag === 'Child' && 'key' in node && node.key === key)
		return 'props' in node ? node.props : undefined
	const children = 'children' in node && Array.isArray(node.children) ? node.children : []
	for (const child of children) {
		const props = propsOf(child, key)
		if (props !== undefined) return props
	}
	return undefined
}

it.effect('Back returns to the Browse page the project was opened from', () =>
	scene({ id: 'sodium', tab: 'description', instanceId: instance.id, browseIndex: 3 }, (s) =>
		quiet(
			s
				.keepPending('content')
				.loadedMany('instance', [
					{ args: { where: { _tag: 'Local' }, instanceId: instance.id }, value: instance },
				])
				.keepPending('versions')
				.loaded('project', project)
				.loaded('projectV3', { id: 'sodium', name: 'Sodium' }),
		)
			.expectMount(InnerHtml({ html: '<p>Body</p>\n' }))
			.expectMount(TrackRows())
			.childEmit(BrowseHeader, 'install-header', { _tag: 'Back' })
			.expectExact(Router.Retry.make({ attempt: { _tag: 'Go', index: 3 } }))
			.resolve(Router.Retry, 'navigated'),
	),
)

it.effect('Switch version opens the version window on the installed file', () =>
	scene({ id: 'sodium', tab: 'description', instanceId: instance.id }, (s) => {
		const args = { where: { _tag: 'Local' as const }, instanceId: instance.id }
		quiet(
			s
				.keepPending('versions')
				.loadedMany('content', [{ args, value: [installedFile] }])
				.loadedMany('instance', [{ args, value: instance }])
				.loaded('project', project)
				.loaded('projectV3', { id: 'sodium', name: 'Sodium' }),
		)
			.expectMount(InnerHtml({ html: '<p>Body</p>\n' }))
			.expectMount(TrackRows())
			.click(HtmlLocator.role('button', { name: 'Switch version' }))
			.check((current) =>
				expect(propsOf(current.view(), 'switch-version-modal')).toMatchObject({
					target: {
						path: 'mods/sodium.jar',
						versionId: 'v1',
						gameVersion: '1.21.1',
						loader: 'fabric',
					},
				}),
			)
	}),
)

it.effect('another version of an installed project replaces its file', () =>
	scene({ id: 'sodium', tab: 'version', versionId: 'v2', instanceId: instance.id }, (s) => {
		const args = { where: { _tag: 'Local' as const }, instanceId: instance.id }
		quiet(
			s
				.keepPending('projectV3')
				.loadedMany('content', [{ args, value: [installedFile] }])
				.loadedMany('instance', [{ args, value: instance }])
				.loaded('project', project)
				.loaded('versions', [{ ...version, id: 'v2' }, version]),
		)
			.keepPending('versionsV3')
			.expectMount(InnerHtml({ html: '<p>Fixes constraints.</p>\n' }))
			.expectMount(TrackRows())
			.click(HtmlLocator.role('button', { name: 'Switch to version' }))
			.expectExact(
				SwitchVersion.make({
					...args,
					projectPath: installedFile.path,
					versionId: 'v2',
					title: 'Sodium',
				}),
			)
			.resolve(SwitchVersion, { _tag: 'Switched' })
	}),
)

it.effect('installing asks for a version when none fits the instance', () =>
	scene({ id: 'sodium', tab: 'description', instanceId: instance.id }, (s) => {
		const args = { where: { _tag: 'Local' as const }, instanceId: instance.id }
		quiet(
			s
				.loadedMany('content', [{ args, value: [] }])
				.loadedMany('instance', [{ args, value: instance }])
				.loaded('project', project)
				.loaded('projectV3', { id: 'sodium', name: 'Sodium' })
				.loaded('versions', [{ ...version, gameVersions: ['1.20.1'] }]),
		)
			.keepPending('versionsV3')
			.expectMount(InnerHtml({ html: '<p>Body</p>\n' }))
			.expectMount(TrackRows())
			.click(HtmlLocator.role('button', { name: 'Install' }))
			.expectNone()
			.childEmit(
				ChooseVersionModal,
				'choose-version',
				ChooseVersionModalEvents.Chose({ versionId: 'v1', compatible: false }),
			)
			.expectExact(InstallVersionAlone.make({ ...args, projectId: 'sodium', versionId: 'v1' }))
			.resolve(InstallVersionAlone, { _tag: 'Installed', projectId: 'sodium' })
	}),
)

it.effect('a modpack becomes an instance of its own, which the shell makes and opens', () =>
	scene({ id: 'sodium', tab: 'description' }, (s) =>
		quiet(
			s
				.loaded('project', { ...project, projectType: 'modpack' })
				.loaded('projectV3', { id: 'sodium', name: 'Sodium' })
				.loaded('versions', [version]),
		)
			.keepPending('versionsV3')
			.expectMount(InnerHtml({ html: '<p>Body</p>\n' }))
			.expectMount(TrackRows())
			.click(HtmlLocator.role('button', { name: 'Install' }))
			.sent(NewInstance, CreateNewInstance({ request: { _tag: 'Modpack', projectId: 'sodium' } })),
	),
)

it.effect('without an instance, the Versions tab starts with the filters Browse had', () =>
	scene({ id: 'sodium', tab: 'versions', gameVersions: ['1.20.1'], loaders: ['fabric'] }, (s) =>
		quiet(
			s
				.keepPending('projectV3')
				.loaded('project', project)
				.loaded('versions', [
					version,
					{ ...version, id: 'v0', versionNumber: 'for-1.20.1', gameVersions: ['1.20.1'] },
				]),
		)
			.keepPending('versionsV3')
			.expectMount(TrackRows())
			.expectMount(FocusInputOnClick({}))
			.expectMount(AnimateWidth({}))
			.expect(Locator.text('for-1.20.1'))
			.toExist()
			.expect(Locator.text(version.versionNumber))
			.toBeAbsent(),
	),
)
