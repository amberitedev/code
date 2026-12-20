import type { Project, SearchHit } from '@amberite/contracts/modrinth'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { Checkbox, Combobox, Popover } from 'effect/ui/kit'
import { Locator } from 'effect/ui/testing'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { expect, it } from '@effect/vitest'

import {
	ModpackAlreadyInstalledModal,
	ModpackAlreadyInstalledModalEvents,
} from '../content/components/ModpackAlreadyInstalledModal.ts'
import { InstallModpack } from '../content/install.ts'
import { OverlayScrollbarsMount } from '../directives/overlayScrollbars.ts'
import { englishIntl } from '../i18n.ts'
import { clientSettings } from '../settings/fixtures.ts'
import { BrowsePage, providedBy } from './BrowsePage.ts'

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
const args = { projectId: 'pack', versionId: 'v1', title: 'Pack', iconUrl: null }
const found = { instanceId: 'local:survival', name: 'Survival' }

it.effect('a modpack this machine has asks before it becomes a second instance', () =>
	Effect.map(HtmlScene.make(BrowsePage, { projectType: 'modpack' }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.expectMount(OverlayScrollbarsMount({ options: { overflow: { x: 'hidden' } }, self: true }))
			.expectMount(
				OverlayScrollbarsMount({ fade: true, options: { overflow: { x: 'hidden', y: 'scroll' } } }),
			)
			.expectMount(FocusInputOnClick({}))
			.loaded('tags', { categories: [], loaders: [], gameVersions: [] })
			// The sidebar's game version search and project search, in sections that are shut.
			.expectMount(
				Locator.inside(Locator.className('my-1'), Locator.className('self-stretch')),
				FocusInputOnClick({}),
			)
			.expectMount(
				Locator.inside(Locator.attr('role', 'search'), Locator.className('self-stretch')),
				FocusInputOnClick({}),
			)
			.loaded('instances', [])
			.loaded('pings', {})
			.loaded('settings', clientSettings)
			.loaded('results', { hits: [pack], hitsPerPage: 20, totalHits: 1 })
			.click(install)
			.expectExact(InstallModpack.make({ ...args, duplicate: false }))
			.resolve(InstallModpack, { _tag: 'AlreadyInstalled', ...args, ...found })
			.childEmit(
				ModpackAlreadyInstalledModal,
				'duplicate',
				ModpackAlreadyInstalledModalEvents.Duplicate(),
			)
			.expectExact(InstallModpack.make({ ...args, duplicate: true }))
			.resolve(InstallModpack, { _tag: 'Installed', projectId: 'pack' })
			.childEmit(
				ModpackAlreadyInstalledModal,
				'duplicate',
				ModpackAlreadyInstalledModalEvents.Closed(),
			),
	),
)

const matches = {
	hits: [{ ...pack, projectId: 'create', projectTypes: ['mod'], title: 'Create' }],
	hitsPerPage: 10,
	totalHits: 1,
}

it.effect(
	'the included content search opens on focus, lists matches, and a pick closes it and adds the project',
	() =>
		Effect.map(HtmlScene.make(BrowsePage, { projectType: 'modpack' }), (scene) =>
			scene
				.shared(I18n, englishIntl)
				.expectMount(OverlayScrollbarsMount({ options: { overflow: { x: 'hidden' } }, self: true }))
				.expectMount(
					OverlayScrollbarsMount({
						fade: true,
						options: { overflow: { x: 'hidden', y: 'scroll' } },
					}),
				)
				.expectMount(FocusInputOnClick({}))
				.loaded('tags', { categories: [], loaders: [], gameVersions: [] })
				// The sidebar's game version search and project search, in sections that are shut.
				.expectMount(
					Locator.inside(Locator.className('my-1'), Locator.className('self-stretch')),
					FocusInputOnClick({}),
				)
				.expectMount(
					Locator.inside(Locator.attr('role', 'search'), Locator.className('self-stretch')),
					FocusInputOnClick({}),
				)
				.loaded('instances', [])
				.loaded('pings', {})
				.loaded('settings', clientSettings)
				.loaded('results', { hits: [pack], hitsPerPage: 20, totalHits: 1 })
				.childEmit(Combobox, 'depends-search', { _tag: 'RequestedOpen', reason: 'input-press' })
				// Open, the search runs: it waits for matches only now.
				.loaded(
					'dependsMatches',
					{
						query: '',
						index: 'relevance',
						offset: 0,
						limit: 10,
						filters: ['project_types IN [`mod`, `resourcepack`, `shader`, `datapack`, `plugin`]'],
					},
					matches,
				)
				.childEmit(Combobox, 'depends-search', {
					_tag: 'Picked',
					value: 'create',
					reason: 'item-press',
				})
				// The pick closed the list, narrowed the results, and looked the project up.
				.keepPending('dependents')
				.loaded('results', { hits: [pack], hitsPerPage: 20, totalHits: 1 })
				.expect(Locator.text('Includes: create'))
				.toExist()
				.childEmit(Combobox, 'depends-search', { _tag: 'RequestedClose', reason: 'escape-key' }),
		),
)

it.effect('closing the included content search without a pick leaves nothing added', () =>
	Effect.map(HtmlScene.make(BrowsePage, { projectType: 'modpack' }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.expectMount(OverlayScrollbarsMount({ options: { overflow: { x: 'hidden' } }, self: true }))
			.expectMount(
				OverlayScrollbarsMount({
					fade: true,
					options: { overflow: { x: 'hidden', y: 'scroll' } },
				}),
			)
			.expectMount(FocusInputOnClick({}))
			.loaded('tags', { categories: [], loaders: [], gameVersions: [] })
			// The sidebar's game version search and project search, in sections that are shut.
			.expectMount(
				Locator.inside(Locator.className('my-1'), Locator.className('self-stretch')),
				FocusInputOnClick({}),
			)
			.expectMount(
				Locator.inside(Locator.attr('role', 'search'), Locator.className('self-stretch')),
				FocusInputOnClick({}),
			)
			.loaded('instances', [])
			.loaded('pings', {})
			.loaded('settings', clientSettings)
			.loaded('results', { hits: [pack], hitsPerPage: 20, totalHits: 1 })
			.childEmit(Combobox, 'depends-search', { _tag: 'RequestedOpen', reason: 'input-press' })
			.keepPending('dependsMatches')
			.childEmit(Combobox, 'depends-search', { _tag: 'RequestedClose', reason: 'escape-key' })
			.expect(Locator.text('Includes: create'))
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

it.effect('the dependency kinds apply when the menu closes', () =>
	Effect.map(
		HtmlScene.make(BrowsePage, { projectType: 'mod', dependencies: ['create'] }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.expectMount(OverlayScrollbarsMount({ options: { overflow: { x: 'hidden' } }, self: true }))
				.expectMount(
					OverlayScrollbarsMount({
						fade: true,
						options: { overflow: { x: 'hidden', y: 'scroll' } },
					}),
				)
				.expectMount(FocusInputOnClick({}))
				.loaded('tags', { categories: [], loaders: [], gameVersions: [] })
				// The sidebar's game version search and project search, in sections that are shut.
				.expectMount(
					Locator.inside(Locator.className('my-1'), Locator.className('self-stretch')),
					FocusInputOnClick({}),
				)
				.expectMount(
					Locator.inside(Locator.attr('role', 'search'), Locator.className('self-stretch')),
					FocusInputOnClick({}),
				)
				.loaded('instances', [])
				.loaded('pings', {})
				.loaded('settings', clientSettings)
				.loaded('results', { hits: [pack], hitsPerPage: 20, totalHits: 1 })
				.loaded('dependents', { id: 'create' }, create)
				.expect(Locator.text('Required'))
				.toExist()
				.childEmit(Popover, 'depends-types', {
					_tag: 'RequestedOpen',
					triggerId: null,
					reason: 'trigger-press',
				})
				.childEmit(Checkbox, 'box:optional', { _tag: 'Toggled', checked: true })
				.expect(Locator.text('Required or optional'))
				.toExist()
				.childEmit(Popover, 'depends-types', {
					_tag: 'RequestedClose',
					reason: 'outside-press',
				})
				.loaded('results', { hits: [], hitsPerPage: 20, totalHits: 0 })
				.expect(Locator.text('Required or optional'))
				.toExist(),
	),
)

it('an instance fixes what fits it: no version for resource packs, the vanilla loader for its shaders', () => {
	const fabric = { gameVersion: '1.21.1', loader: 'fabric' }
	expect(providedBy('mod', fabric)).toEqual([
		{ id: 'game_version', option: '1.21.1' },
		{ id: 'loader', option: 'fabric' },
	])
	expect(providedBy('datapack', fabric)).toEqual([{ id: 'game_version', option: '1.21.1' }])
	expect(providedBy('resourcepack', fabric)).toEqual([])
	expect(providedBy('shader', { gameVersion: '1.21.1', loader: 'vanilla' })).toEqual([
		{ id: 'loader', option: 'vanilla' },
	])
	expect(providedBy('mod', undefined)).toEqual([])
})
