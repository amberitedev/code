import type { Instance, Process } from '@amberite/contracts/engine'
import type { Project, SearchHit } from '@amberite/contracts/modrinth'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { AnimateHeight, AnimateWidth } from '@amberite/ui/composables/animated-size'
import { I18n } from '@amberite/ui/providers/i18n'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Component, Router } from 'effect/ui'
import { Combobox, Popover } from 'effect/ui/kit'
import { Locator } from 'effect/ui/testing'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { expect, it } from '@effect/vitest'

import {
	InstallToPlayModal,
	InstallToPlayModalEvents,
} from '../content/components/InstallToPlayModal.ts'
import { InstallProject } from '../content/install.ts'
import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { englishIntl } from '../i18n.ts'
import { clientSettings } from '../settings/fixtures.ts'
import { SetUpFromBrowse } from '../servers/components/SetUpFromBrowse.ts'
import { BrowseHeader } from './BrowseHeader.ts'
import { BrowsePage, conflictOf } from './BrowsePage.ts'
import { ChooseVersionModal, ChooseVersionModalEvents } from './ChooseVersionModal.ts'
import { JoinServerProject, StopInstance } from '../playing/commands.ts'
import { instance } from '../playing/testInstance.ts'
import { AppRoute } from '../routes.ts'
import { RevealOpened } from './BrowseSidebar.ts'
import { IntoSidebar } from '../shell/sidebar.ts'
import { CreateNewInstance, InstallServer, NewInstance } from '../shell/new-instance.ts'

const pack: SearchHit = {
	projectId: 'pack',
	projectTypes: ['modpack'],
	title: 'Pack',
	description: '',
	author: 'someone',
	categories: ['fabric'],
	displayCategories: [],
	loaders: ['mrpack'],
	versionId: 'v1',
	downloads: 0,
	follows: 0,
	dateCreated: '',
	dateModified: '',
}

const install = HtmlLocator.role('button', { name: 'Install' })
/** The buttons of a card, which glide to their width. */
const cardButton = Locator.className('[justify-content:safe_center]')

const filterSection = (title: string) =>
	Locator.make(`the ${title} section`, (root) =>
		Locator.elements(root).filter(
			(node) => node.tag === 'section' && Locator.textOf(node).startsWith(title),
		),
	)

interface Playing {
	readonly instances?: ReadonlyArray<Instance>
	readonly processes?: ReadonlyArray<Process>
}

/** The page with its tags, instances and one result there. */
const noNewInstance = {
	tab: null,
	run: 0,
	duplicate: null,
	unknownPack: null,
	warning: false,
	installingServers: [],
	startingModpacks: [],
}

const openPage = (
	props: Schema.Schema.Type<typeof BrowsePage.props>,
	hit: SearchHit = pack,
	{ instances = [], processes = [] }: Playing = {},
) =>
	Effect.map(HtmlScene.make(BrowsePage, props), (scene) => {
		const withTags = scene
			.shared(I18n, englishIntl)
			.shared(NewInstance, noNewInstance)
			.expectMount(OverlayScrollbarsMount({ options: { overflow: { x: 'hidden' } }, self: true }))
			.expectMount(IntoSidebar())
			.expectMount(FocusInputOnClick({}))
			.loaded('tags', { categories: [], loaders: [], gameVersions: [] })
		const withDepends = (withTags: typeof scene) => {
			const depends = withTags.expectMount(
				Locator.inside(Locator.attr('role', 'search'), Locator.className('self-stretch')),
				FocusInputOnClick({}),
			)
			// Without tags only an instance has a section that folds, as a server's Environment does not.
			if (props.coreId === undefined) return depends.expectMount(AnimateHeight({}))
			return props.from === undefined
				? depends
						.loaded('instance', instance('survival'))
						.loaded(
							'content',
							{ where: { _tag: 'Core', coreId: 'core', name: 'core' }, instanceId: 'survival' },
							[],
						)
				: depends
						.loaded('instance', instance('new', { gameVersion: '', loader: 'vanilla' }))
						.keepPending('content')
		}
		// Servers have filters of their own, and no "Depends on" search.
		const settled =
			props.projectType === 'server'
				? ['Type', 'Region', 'Status'].reduce(
						(scene, title) =>
							scene.expectMount(
								Locator.inside(filterSection(title), Locator.className('overflow-y-clip')),
								AnimateHeight({}),
							),
						withTags,
					)
				: withDepends(withTags)
		return settled
			.loaded('instances', instances)
			.loaded('processes', processes)
			.loaded('pings', {})
			.loaded('settings', clientSettings)
			.loaded('results', { hits: [hit], hitsPerPage: 20, totalHits: 1 })
			.expectMount(HtmlLocator.role('button', { name: 'Results per page: 20' }), AnimateWidth({}))
			.expectMount(HtmlLocator.role('button', { name: 'Sort: Relevance' }), AnimateWidth({}))
			.expectMount(RevealOpened({}))
			.expectMount(cardButton, AnimateWidth({}))
	})

it.effect('a modpack becomes an instance of its own, which the shell makes', () =>
	Effect.map(openPage({ projectType: 'modpack' }), (scene) =>
		scene
			.click(install)
			.sent(
				NewInstance,
				CreateNewInstance({ request: { _tag: 'Modpack', projectId: 'pack', versionId: 'v1' } }),
			),
	),
)

it.effect('playing a modpack server no instance has asks first, then installs and joins it', () => {
	const content = { kind: 'modpack' as const, projectId: 'pack', versionId: 'v1' }
	const address = 'play.example.net'
	const smp = { ...pack, projectId: 'smp', projectTypes: ['minecraft_java_server'], title: 'SMP' }
	const play = HtmlLocator.role('button', { name: 'Play' })
	const modal = 'install-to-play:smp'
	return Effect.map(
		openPage({ projectType: 'server' }, { ...smp, minecraftJavaServer: { address, content } }),
		(scene) =>
			scene
				.keepPending('pings')
				.click(play)
				.resolve(JoinServerProject, null)
				.expectNone()
				// Closed without installing, the server can be played again.
				.childEmit(InstallToPlayModal, modal, InstallToPlayModalEvents.Closed())
				.click(play)
				.resolve(JoinServerProject, null)
				.childEmit(InstallToPlayModal, modal, InstallToPlayModalEvents.Install())
				.sent(
					NewInstance,
					InstallServer({
						server: { projectId: 'smp', name: 'SMP', iconUrl: null, address, content },
					}),
				)
				.childEmit(InstallToPlayModal, modal, InstallToPlayModalEvents.Closed()),
	)
})

it.effect('a server an instance is playing shows Stop, which ends that game', () => {
	const smp = { ...pack, projectId: 'smp', projectTypes: ['minecraft_java_server'], title: 'SMP' }
	const playing = {
		instances: [instance('survival', { link: { _tag: 'ServerProject', projectId: 'smp' } })],
		processes: [
			{
				processId: 'game',
				instanceId: 'survival',
				instancePath: 'survival',
				instanceName: 'Survival',
				startTime: DateTime.makeUnsafe(0),
				stop: 'ask' as const,
			},
		],
	}
	return Effect.map(openPage({ projectType: 'server' }, smp, playing), (scene) =>
		scene
			.expect(HtmlLocator.role('button', { name: 'Play' }))
			.toBeAbsent()
			.click(HtmlLocator.role('button', { name: 'Stop' }))
			.expectExact(StopInstance.make({ instanceId: 'survival', force: false }))
			.resolve(StopInstance, Component.noop),
	)
})

const matches = {
	hits: [{ ...pack, projectId: 'create', projectTypes: ['mod'], title: 'Create' }],
	hitsPerPage: 10,
	totalHits: 1,
}

it.effect(
	'the included content search opens on focus, lists matches, and a pick closes it and adds the project',
	() =>
		Effect.map(openPage({ projectType: 'modpack' }), (scene) =>
			scene
				.childEmit(Combobox, 'depends-search', { _tag: 'RequestedOpen', reason: 'input-press' })
				.childEmit(Combobox, 'depends-search', {
					_tag: 'RequestedInputValue',
					inputValue: 'crea',
					reason: 'input-change',
				})
				.loaded('dependsMatches', matches)
				.childEmit(Combobox, 'depends-search', {
					_tag: 'Picked',
					value: 'create',
					reason: 'item-press',
				})
				// The pick closed the list, narrowed the results, and looked the project up.
				.loaded('dependents', { id: 'create' }, create)
				.loaded('results', { hits: [pack], hitsPerPage: 20, totalHits: 1 })
				.expect(HtmlLocator.role('button', { name: 'Remove Create' }))
				.toExist()
				.childEmit(Combobox, 'depends-search', { _tag: 'RequestedClose', reason: 'escape-key' }),
		),
)

it.effect('closing the included content search without a pick leaves nothing added', () =>
	Effect.map(openPage({ projectType: 'modpack' }), (scene) =>
		scene
			.childEmit(Combobox, 'depends-search', { _tag: 'RequestedOpen', reason: 'input-press' })
			.childEmit(Combobox, 'depends-search', { _tag: 'RequestedClose', reason: 'escape-key' })
			.expect(HtmlLocator.role('button', { name: 'Remove Create' }))
			.toBeAbsent(),
	),
)

const create: Project = {
	id: 'create',
	projectType: 'mod',
	team: 'team',
	title: 'Create',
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

it.effect('each project content depends on has its own kinds, applied when its menu closes', () =>
	Effect.map(openPage({ projectType: 'mod', dependencies: ['create', 'sodium'] }), (scene) =>
		scene
			.loaded('dependents', { id: 'create' }, create)
			.loaded('dependents', { id: 'sodium' }, { ...create, id: 'sodium', title: 'Sodium' })
			.childEmit(Popover, 'depends-types:sodium', {
				_tag: 'RequestedOpen',
				triggerId: null,
				reason: 'trigger-press',
			})
			.click(HtmlLocator.role('option', { name: 'Optional' }))
			.childEmit(Popover, 'depends-types:sodium', {
				_tag: 'RequestedClose',
				reason: 'outside-press',
			})
			.loaded('results', { hits: [], hitsPerPage: 20, totalHits: 0 })
			.expect(Locator.text('2 types'))
			.toExist()
			.expect(Locator.text('Required'))
			.toExist(),
	),
)

it('filters unlocked to what an instance cannot run ask for a version of their own', () => {
	const fabric = { gameVersion: '1.21.1', loader: 'fabric' }
	const forge = [{ type: 'loader', option: 'forge' }]
	expect(conflictOf('mod', fabric, forge, ['loader'])).toEqual({
		gameVersions: ['1.21.1'],
		loaders: ['forge'],
	})
	expect(conflictOf('mod', fabric, forge, [])).toBeUndefined()
	expect(
		conflictOf('mod', fabric, [...forge, { type: 'loader', option: 'fabric' }], ['loader']),
	).toBeUndefined()
	expect(conflictOf('shader', fabric, [{ type: 'game_version', option: '1.20.1' }], [])).toEqual({
		gameVersions: ['1.20.1'],
		loaders: [],
	})
})

it.effect(
	'with an instance open, a locked filter unlocks on its value and a chosen version goes in',
	() => {
		const at = { where: { _tag: 'Local' as const }, instanceId: 'survival' }
		const mod = { ...pack, projectId: 'sodium', projectTypes: ['mod'], title: 'Sodium' }
		const loaderSection = filterSection('Loader')
		const fabric = { name: 'fabric', icon: '', supportedProjectTypes: ['mod'] }
		return Effect.map(
			HtmlScene.make(BrowsePage, { projectType: 'mod', instanceId: 'survival' }),
			(scene) =>
				scene
					.shared(I18n, englishIntl)
					.shared(NewInstance, noNewInstance)
					.expectMount(
						OverlayScrollbarsMount({ options: { overflow: { x: 'hidden' } }, self: true }),
					)
					.expectMount(IntoSidebar())
					.expectMount(FocusInputOnClick({}))
					.loaded('instance', instance('survival'))
					.loaded('tags', { categories: [], loaders: [fabric], gameVersions: [] })
					.expectMount(
						Locator.inside(Locator.attr('role', 'search'), Locator.className('self-stretch')),
						FocusInputOnClick({}),
					)
					.loaded('content', at, [])
					.loaded('instances', [])
					.loaded('processes', [])
					.loaded('pings', {})
					.loaded('settings', clientSettings)
					// Enough for page numbers above and below, each with a gap.
					.loaded('results', { hits: [mod], hitsPerPage: 20, totalHits: 200 })
					.expectMount(
						HtmlLocator.role('button', { name: 'Results per page: 20' }),
						AnimateWidth({}),
					)
					.expectMount(HtmlLocator.role('button', { name: 'Sort: Relevance' }), AnimateWidth({}))
					.expectMount(
						Locator.and(Locator.tag('nav'), Locator.className('overflow-hidden')),
						AnimateWidth({}),
					)
					.expectMount(AnimateHeight({}))
					.expectMount(RevealOpened({}))
					.expectMount(cardButton, AnimateWidth({}))
					.click(Locator.inside(loaderSection, HtmlLocator.role('button', { name: 'Unlock' })))
					.expectMount(
						Locator.inside(loaderSection, Locator.className('overflow-y-clip')),
						AnimateHeight({}),
					)
					.expect(Locator.text('Results may not run in survival'))
					.toBeAbsent()
					.click(HtmlLocator.role('button', { name: 'Choose version' }))
					.childEmit(
						ChooseVersionModal,
						'choose-version',
						ChooseVersionModalEvents.Chose({ versionId: 'v1', compatible: true }),
					)
					.expectExact(
						InstallProject.make({
							...at,
							projectId: 'sodium',
							versionId: 'v1',
							projectType: 'mod',
						}),
					)
					.resolve(InstallProject, { _tag: 'Installed', projectId: 'sodium' })
					// The instance's content does not list it yet.
					.expect(HtmlLocator.role('button', { name: 'Installed' }))
					.toExist(),
		)
	},
)

it.effect('for a server being set up, Install opens its setup and Back returns to it', () => {
	const props = { projectType: 'modpack', instanceId: 'new', coreId: 'core' }
	return Effect.map(openPage({ ...props, from: 'onboarding' }), (scene) =>
		scene
			.click(install)
			.expectNone()
			.childEmit(SetUpFromBrowse, 'set-up', { _tag: 'Closed' })
			.childEmit(BrowseHeader, 'header', { _tag: 'Back' })
			.expectExact(
				Router.push(AppRoute, {
					_tag: 'ServerManageOverview',
					params: { id: 'new' },
					search: { open: 'setup' },
				}),
			)
			.resolve(Router.Push, 'navigated'),
	)
})

it.effect(
	'Back asks about the picks for a server first, and without any goes to its content',
	() => {
		const props = { projectType: 'mod', instanceId: 'survival', coreId: 'core' }
		const mod = { ...pack, projectId: 'sodium', projectTypes: ['mod'], title: 'Sodium' }
		const picked = {
			projectId: 'sodium',
			title: 'Sodium',
			iconUrl: null,
			projectType: 'mod',
			versionId: 'v1',
			alone: false,
			needs: [],
		}
		return Effect.map(openPage(props, mod), (scene) => {
			scene
				.loaded('picks', [picked])
				.expect(HtmlLocator.role('button', { name: 'Selected' }))
				.toExist()
				.childEmit(BrowseHeader, 'header', { _tag: 'Back' })
				.expectNone()
			return scene
				.loaded('picks', [])
				.childEmit(BrowseHeader, 'header', { _tag: 'Back' })
				.expectExact(
					Router.push(AppRoute, {
						_tag: 'ServerManageContent',
						params: { id: 'survival' },
						search: {},
					}),
				)
				.resolve(Router.Push, 'navigated')
		})
	},
)
