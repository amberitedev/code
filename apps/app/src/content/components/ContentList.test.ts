import { type ContentRow, type Instance, InstanceNotFound } from '@amberite/contracts/engine'
import type { Project } from '@amberite/contracts/modrinth'
import { FitActionBar } from '@amberite/ui/components/base/FloatingActionBar'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { AnimateWidth } from '@amberite/ui/composables/animated-size'
import { StickyObserverMount } from '@amberite/ui/composables/sticky-observer'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Locator } from 'effect/ui/testing'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { ChangeContent, SetSides } from '../commands.ts'
import { defaultContentView } from '../content-view.ts'
import { ContentList } from './ContentList.ts'

const file = (path: string): ContentRow => ({
	path,
	file_name: path.slice('mods/'.length),
	hash: path,
	size: 1,
	enabled: true,
	locked: false,
	project_type: 'mod',
	project_id: null,
	version_id: null,
	update_version_id: null,
	modified: null,
	source_kind: null,
	embedded_metadata: null,
})

const instance = (installStage: Instance['installStage']): Instance => ({
	id: 'local:survival',
	kind: { _tag: 'Client' },
	path: 'survival',
	installStage,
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
})

const at = { where: { _tag: 'Local' as const }, instanceId: 'local:survival' }
const toolbar = HtmlLocator.role('toolbar')
const deleteSelected = HtmlLocator.role('button', { name: 'Delete' }).pipe(Locator.inside(toolbar))

it.effect(
	'deleting selected content asks first, then deletes all of it and clears the selection',
	() =>
		Effect.map(HtmlScene.make(ContentList, at), (scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('instance', instance('installed'))
				.loaded('runs', [])
				.loaded('groups', [])
				.loaded('view', defaultContentView)
				.loaded('content', [file('mods/a.jar'), file('mods/b.jar')])
				.loaded('linked', null)
				.expectMount(StickyObserverMount({ label: 'ContentTable' }))
				.expectMount(FocusInputOnClick({}))
				.expectMount(HtmlLocator.role('button', { name: 'Sort: Name, A-Z' }), AnimateWidth({}))
				.expectMount(HtmlLocator.role('button', { name: 'Group by' }), AnimateWidth({}))
				.click(HtmlLocator.role('checkbox', { name: 'Select a.jar' }))
				.expectMount(FitActionBar({}))
				.click(HtmlLocator.role('checkbox', { name: 'Select b.jar' }))
				.click(deleteSelected)
				.expectNone()
				.click(HtmlLocator.role('button', { name: 'Delete 2 mods' }))
				.expectExact(
					ChangeContent.make({ ...at, paths: ['mods/a.jar', 'mods/b.jar'], change: 'remove' }),
				)
				.expect(Locator.text('Deleting 2 mods'))
				.toExist()
				.resolve(ChangeContent, { _tag: 'FinishedChange', paths: ['mods/a.jar', 'mods/b.jar'] })
				.expect(toolbar)
				.toBeAbsent(),
		),
)

it.effect('deleting selected content leaves out what a search hides', () =>
	Effect.map(HtmlScene.make(ContentList, at), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('instance', instance('installed'))
			.loaded('runs', [])
			.loaded('groups', [])
			.loaded('view', defaultContentView)
			.loaded('content', [file('mods/a.jar'), file('mods/b.jar')])
			.loaded('linked', null)
			.expectMount(StickyObserverMount({ label: 'ContentTable' }))
			.expectMount(FocusInputOnClick({}))
			.expectMount(HtmlLocator.role('button', { name: 'Sort: Name, A-Z' }), AnimateWidth({}))
			.expectMount(HtmlLocator.role('button', { name: 'Group by' }), AnimateWidth({}))
			.click(HtmlLocator.role('checkbox', { name: 'Select a.jar' }))
			.expectMount(FitActionBar({}))
			.click(HtmlLocator.role('checkbox', { name: 'Select b.jar' }))
			.type(HtmlLocator.role('textbox'), 'b.jar')
			.click(deleteSelected)
			.click(HtmlLocator.role('button', { name: 'Delete 1 mod' }))
			.expectExact(ChangeContent.make({ ...at, paths: ['mods/b.jar'], change: 'remove' }))
			.resolve(ChangeContent, { _tag: 'FinishedChange', paths: ['mods/b.jar'] }),
	),
)

it.effect('what a bulk delete could not take stays selected', () =>
	Effect.map(HtmlScene.make(ContentList, at), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('instance', instance('installed'))
			.loaded('runs', [])
			.loaded('groups', [])
			.loaded('view', defaultContentView)
			.loaded('content', [file('mods/a.jar'), file('mods/b.jar')])
			.loaded('linked', null)
			.expectMount(StickyObserverMount({ label: 'ContentTable' }))
			.expectMount(FocusInputOnClick({}))
			.expectMount(HtmlLocator.role('button', { name: 'Sort: Name, A-Z' }), AnimateWidth({}))
			.expectMount(HtmlLocator.role('button', { name: 'Group by' }), AnimateWidth({}))
			.click(HtmlLocator.role('checkbox', { name: 'Select a.jar' }))
			.expectMount(FitActionBar({}))
			.click(HtmlLocator.role('checkbox', { name: 'Select b.jar' }))
			.click(deleteSelected)
			.click(HtmlLocator.role('button', { name: 'Delete 2 mods' }))
			.resolve(ChangeContent, {
				_tag: 'FailedChange',
				paths: ['mods/a.jar', 'mods/b.jar'],
				failed: ['mods/b.jar'],
				change: 'remove',
				reason: 'disk full',
			})
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'An error occurred', text: 'disk full', type: 'error' },
				}),
			)
			.expect(Locator.text('1 selected'))
			.toExist(),
	),
)

it.effect('a file the running server holds says to stop it, and the list stays', () => {
	const server = {
		where: { _tag: 'Core' as const, coreId: 'home', name: 'Home' },
		instanceId: 'smp',
	}
	return Effect.map(HtmlScene.make(ContentList, server), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('instance', instance('installed'))
			.loaded('runs', [])
			.loaded('groups', [])
			.loaded('view', defaultContentView)
			.loaded('content', [file('mods/lithium.jar')])
			.loaded('linked', null)
			.expectMount(StickyObserverMount({ label: 'ContentTable' }))
			.expectMount(FocusInputOnClick({}))
			.expectMount(HtmlLocator.role('button', { name: 'Sort: Name, A-Z' }), AnimateWidth({}))
			.expectMount(HtmlLocator.role('button', { name: 'Group by' }), AnimateWidth({}))
			.click(HtmlLocator.role('switch', { name: 'lithium.jar' }))
			.expectExact(
				ChangeContent.make({ ...server, paths: ['mods/lithium.jar'], change: 'disable' }),
			)
			.resolve(ChangeContent, {
				_tag: 'FileInUse',
				paths: ['mods/lithium.jar'],
				failed: ['mods/lithium.jar'],
				change: 'disable',
				path: 'mods/lithium.jar',
			})
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Failed to enable or disable lithium.jar',
						text: 'Stop the server to change lithium.jar.',
						type: 'error',
					},
				}),
			)
			.expect(HtmlLocator.role('switch', { name: 'lithium.jar' }))
			.toBeDisabled(false),
	)
})

it.effect('the content of an instance still installing cannot change', () =>
	Effect.map(HtmlScene.make(ContentList, at), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('instance', instance('packInstalling'))
			.loaded('runs', [])
			.loaded('groups', [])
			.loaded('view', defaultContentView)
			.loaded('content', [file('mods/a.jar')])
			.loaded('linked', null)
			.expectMount(StickyObserverMount({ label: 'ContentTable' }))
			.expectMount(FocusInputOnClick({}))
			.expectMount(HtmlLocator.role('button', { name: 'Sort: Name, A-Z' }), AnimateWidth({}))
			.expectMount(HtmlLocator.role('button', { name: 'Group by' }), AnimateWidth({}))
			.expect(HtmlLocator.role('switch', { name: 'a.jar' }))
			.toBeDisabled(),
	),
)

const pack: Project = {
	id: 'pack',
	projectType: 'modpack',
	team: 'team',
	title: 'Pack',
	description: '',
	body: '',
	status: 'approved',
	clientSide: 'required',
	serverSide: 'required',
	categories: [],
	additionalCategories: [],
	loaders: ['fabric'],
	gameVersions: ['1.21.1'],
	versions: ['v1'],
	downloads: 0,
	followers: 0,
	license: { id: 'MIT', name: 'MIT' },
	gallery: [],
	published: DateTime.makeUnsafe(0),
	updated: DateTime.makeUnsafe(0),
}

it.effect('an instance that does not exist says so and links home', () =>
	Effect.map(HtmlScene.make(ContentList, at), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loadFailed('instance', new InstanceNotFound({ instanceId: 'local:survival' }))
			.loaded('runs', [])
			.loaded('groups', [])
			.loaded('view', defaultContentView)
			.loadFailed('content', new InstanceNotFound({ instanceId: 'local:survival' }))
			.loaded('linked', null)
			.expect(Locator.text('This instance doesn’t exist'))
			.toExist()
			.expect(HtmlLocator.role('link', { name: 'Back to home' }))
			.toHaveAttribute('href', '/'),
	),
)

const serverSide = HtmlLocator.role('button', { name: 'Server' })

const serverFile = (row: Partial<ContentRow>): ContentRow => ({
	...file('mods/sodium.jar'),
	server: {
		disabled_server: true,
		disabled_player: false,
		sides_unlocked: false,
		server_override: false,
		installed: true,
	},
	...row,
})

const onServer = {
	where: { _tag: 'Core' as const, coreId: 'home', name: 'Home' },
	instanceId: 'smp',
}

const serverContent = (row: ContentRow) =>
	Effect.map(HtmlScene.make(ContentList, { ...onServer, sides: true }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('instance', instance('installed'))
			.loaded('runs', [])
			.loaded('groups', [])
			.loaded('view', defaultContentView)
			.loaded('content', [row])
			.loaded('linked', null)
			.expectMount(StickyObserverMount({ label: 'ContentTable' }))
			.expectMount(FocusInputOnClick({}))
			.expectMount(HtmlLocator.role('button', { name: 'Sort: Name, A-Z' }), AnimateWidth({})),
	)

it.effect('turning a client-only mod on for the server asks first', () =>
	Effect.map(serverContent(serverFile({ project_id: 'pack' })), (scene) =>
		scene
			.loadedMany('projects', [
				{
					args: { id: 'pack' },
					value: { ...pack, projectType: 'mod', title: 'Sodium', serverSide: 'unsupported' },
				},
			])
			.loadedMany('teams', [{ args: { id: 'team' }, value: [] }])
			.expectMount(HtmlLocator.role('button', { name: 'Group by' }), AnimateWidth({}))
			.click(serverSide)
			.expectNone()
			.click(HtmlLocator.role('button', { name: 'Enable' }))
			.expectExact(
				SetSides.make({
					...onServer,
					path: 'mods/sodium.jar',
					sides: [{ side: 'server', enabled: true }],
				}),
			)
			.resolve(SetSides, { _tag: 'FinishedChange', paths: ['mods/sodium.jar'] }),
	),
)

it.effect('a file no side has reads as off, and turning it on gives it both sides', () => {
	const off = serverFile({})
	const toggle = HtmlLocator.role('switch', { name: 'sodium.jar' })
	return Effect.map(
		serverContent({ ...off, server: { ...off.server!, disabled_player: true } }),
		(scene) =>
			scene
				.expectMount(HtmlLocator.role('button', { name: 'Group by' }), AnimateWidth({}))
				.expect(toggle)
				.toHaveAttribute('aria-checked', 'false')
				.click(toggle)
				.expectExact(
					SetSides.make({
						...onServer,
						path: 'mods/sodium.jar',
						sides: [
							{ side: 'server', enabled: true },
							{ side: 'player', enabled: true },
						],
					}),
				)
				.resolve(SetSides, { _tag: 'FinishedChange', paths: ['mods/sodium.jar'] }),
	)
})

it.effect(
	"a server's mod that no side has is off, and enabling the selection gives it back",
	() => {
		const row = serverFile({
			server: { ...serverFile({}).server!, disabled_server: true, disabled_player: true },
		})
		return Effect.map(serverContent(row), (scene) =>
			scene
				.expectMount(HtmlLocator.role('button', { name: 'Group by' }), AnimateWidth({}))
				.click(HtmlLocator.role('checkbox', { name: 'Select sodium.jar' }))
				.expectMount(FitActionBar({}))
				.click(HtmlLocator.role('button', { name: 'Enable' }).pipe(Locator.inside(toolbar)))
				.expectExact(
					SetSides.make({
						...onServer,
						path: 'mods/sodium.jar',
						sides: [
							{ side: 'server', enabled: true },
							{ side: 'player', enabled: true },
						],
					}),
				)
				.resolve(SetSides, { _tag: 'FinishedChange', paths: ['mods/sodium.jar'] }),
		)
	},
)

it.effect("a server's file can be switched back before its Core answers", () => {
	const row = serverFile({ server: { ...serverFile({}).server!, disabled_server: false } })
	const toggle = HtmlLocator.role('switch', { name: 'sodium.jar' })
	const change = { ...onServer, paths: ['mods/sodium.jar'] }
	return Effect.map(serverContent(row), (scene) =>
		scene
			.expectMount(HtmlLocator.role('button', { name: 'Group by' }), AnimateWidth({}))
			.click(toggle)
			.loaded('content', [{ ...row, enabled: false }], { patched: true })
			.click(toggle)
			.expectExact(
				ChangeContent.make({ ...change, change: 'disable' }),
				ChangeContent.make({ ...change, change: 'enable' }),
			)
			.resolve(ChangeContent, { _tag: 'FinishedChange', paths: change.paths })
			.resolve(ChangeContent, { _tag: 'FinishedChange', paths: change.paths }),
	)
})
