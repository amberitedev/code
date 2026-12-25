import { Backend } from '@amberite/client-runtime/backend'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Cores } from '@amberite/client-runtime/core'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { ContentGroups } from '@amberite/client-runtime/queries/content/ContentGroups'
import {
	InstanceContent,
	InstanceInfo,
	LinkedModpack,
	LinkedModpackContent,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import {
	GetOrganization,
	GetProject,
	GetTeamMembers,
	GetVersion,
} from '@amberite/client-runtime/queries/modrinth'
import { WatchClientSettings } from '@amberite/client-runtime/queries/desktop'
import { Workflows } from '@amberite/client-runtime/queries/workflows'
import { type ContentGroup, type ContentRow, InstanceNotFound } from '@amberite/contracts/engine'
import type { Project, Version } from '@amberite/contracts/modrinth'
import { ProvideI18n } from '@amberite/ui/providers/i18n'
import { ProvideNotifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import { FileUrls, Opener } from '@rsfx/platform-tauri'
import * as DateTime from 'effect/DateTime'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { HttpClient } from 'effect/http'
import { Persistence } from 'effect/persistence'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { TestClock } from 'effect/testing'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { ToastProvider } from 'effect/ui/kit'
import { Locator, TestHost } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import {
	ChangeContent,
	ChangeContentGroups,
	CheckFiles,
	SetSides,
	ShowFile,
	GroupChangeFailed,
	RefreshUpdates,
	RetryContent,
	ShowTab,
	StopWarning,
	UploadContent,
} from '../commands.ts'
import { clientSettings } from '../../settings/fixtures.ts'
import { defaultContentView, type GroupBy } from '../content-view.ts'
import { KeptContentView, SaveContentView } from '../kept-view.ts'
import { ContentListNoDeps } from './ContentList.ts'

const file = (name: string, row: Partial<ContentRow> = {}): ContentRow => ({
	path: `mods/${name}`,
	file_name: name,
	hash: name,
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
	...row,
})

const project = (id: string): Project => ({
	id,
	projectType: 'mod',
	team: 'team',
	title: id,
	description: '',
	body: '',
	status: 'approved',
	clientSide: 'required',
	serverSide: 'required',
	categories: [],
	additionalCategories: [],
	loaders: ['fabric'],
	gameVersions: ['1.21.1'],
	versions: [],
	downloads: 0,
	followers: 0,
	license: { id: 'MIT', name: 'MIT' },
	gallery: [],
	published: DateTime.makeUnsafe(0),
	updated: DateTime.makeUnsafe(0),
})

/** A version of Lithium, which needs Sodium. */
const version = (id: string): Version => ({
	id,
	projectId: 'Lithium',
	authorId: 'a',
	name: id,
	versionNumber: id,
	versionType: 'release',
	status: 'listed',
	featured: false,
	datePublished: DateTime.makeUnsafe(0),
	downloads: 0,
	loaders: ['fabric'],
	gameVersions: ['1.21.1'],
	dependencies: [{ projectId: 'Sodium', versionId: null, dependencyType: 'required' }],
	files: [],
})

const speed: ContentGroup = {
	id: 'speed',
	projectType: 'mod',
	name: 'Speed',
	itemKeys: ['file:sodium.jar'],
}

const live = <A>(value: A) => Stream.concat(Stream.make(value), Stream.never)

const offline = HttpClient.make(() => Effect.never)

/** The list of `content`, whose group changes wait for `answer`. */
const makeHost = (
	content: ReadonlyArray<ContentRow>,
	groupBy: GroupBy,
	answer: Effect.Effect<null, GroupChangeFailed> = Effect.never,
) => {
	const List = ContentListNoDeps.pipe(
		Component.provide(
			Layer.mergeAll(
				InstanceInfo.toLayer(({ instanceId }) => Stream.fail(new InstanceNotFound({ instanceId }))),
				Workflows.toLayer(() => live([])),
				InstanceContent.toLayer(() => live(content)),
				LinkedModpack.toLayer(() => live(null)),
				LinkedModpackContent.toLayer(() => Effect.succeed([])),
				ContentGroups.toLayer(() => live([speed])),
				KeptContentView.toLayer(() =>
					Effect.succeed({ ...defaultContentView, groupBy: { mod: groupBy } }),
				),
				SaveContentView.toLayer(() => Effect.void),
				GetProject.toLayer(({ id }) => Effect.succeed(project(id))),
				GetVersion.toLayer(({ id }) => Effect.succeed(version(id))),
				GetTeamMembers.toLayer(() => Effect.never),
				GetOrganization.toLayer(() => Effect.never),
				ShowTab.toLayer(() => Effect.void),
				ChangeContent.layer,
				SetSides.toLayer(() => Effect.never),
				ChangeContentGroups.toLayer(() => answer),
				RefreshUpdates.layer,
				UploadContent.layer,
				CheckFiles.layer,
				StopWarning.layer,
				RetryContent.layer,
				ShowFile.toLayer(() => Effect.never),
				WatchClientSettings.toLayer(() => live(clientSettings)),
			),
		),
	)
	return Html.component({ name: 'Host', model: Schema.Null, message: UiSchema.TaggedEnum({}) })
		.make({
			init: () => null,
			update: ($) => $.model,
			view: (h) =>
				ProvideI18n(h, {
					props: { intl: englishIntl },
					view: () =>
						ToastProvider(h, {
							view: ({ toasts }) =>
								ProvideNotifications(h, {
									props: { open: toasts.map(({ id }) => id) },
									view: () =>
										h.div.children(
											List(h, { props: { where: { _tag: 'Local' }, instanceId: 'local:a' } }),
											toasts.map(({ id, description }) => h.p.key(id).children(description)),
										),
								}),
						}),
				}),
		})
		.pipe(
			Component.provide(
				Layer.mergeAll(
					Layer.mock(Engine)({}),
					Layer.mock(Cores)({}),
					Layer.mock(Backend)({}),
					Layer.mock(Desktop)({}),
					Layer.mock(Opener.Opener)({}),
					Layer.succeed(FileUrls.FileUrls)({ url: (path) => path }),
					Modrinth.layer({ userAgent: 'amberite/tests' }).pipe(
						Layer.provide(Layer.succeed(HttpClient.HttpClient, offline)),
						Layer.provide(Persistence.layerMemory),
					),
				),
			),
		)
}

/** The list fades in once its content is there. */
const fadeIn = TestClock.adjust('1 second')

it.effect('content dropped on a group moves at once, and goes back if the engine refuses', () =>
	Effect.gen(function* () {
		const answer = yield* Deferred.make<null, GroupChangeFailed>()
		const play = yield* HtmlPlay.make(
			makeHost([file('sodium.jar'), file('lithium.jar')], 'custom', Deferred.await(answer)),
			{},
		)
		yield* fadeIn
		const section = (name: string) => HtmlLocator.role('rowgroup', { name })
		const lithium = HtmlLocator.role('checkbox', { name: 'Select lithium.jar' })
		yield* play.expect(lithium.pipe(Locator.inside(section('Ungrouped')))).toExist()

		yield* play.fire(lithium, 'dragstart', {})
		yield* play.drop(section('Speed'), { data: { 'application/x-amberite-grouped-row': '' } })
		yield* play.expect(lithium.pipe(Locator.inside(section('Speed')))).toExist()

		yield* Deferred.fail(answer, new GroupChangeFailed({ reason: 'No room.' }))
		yield* play.expect(lithium.pipe(Locator.inside(section('Ungrouped')))).toExist()
		yield* play.expect(Locator.text('No room.')).toExist()
	}).pipe(Effect.provide([TestHost.layer(), Reactivity.layer])),
)

it.effect('a tab keeps its filter to itself, and has it again on the way back', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(
			makeHost([file('sodium.jar'), file('bsl.zip', { project_type: 'shaderpack' })], 'none'),
			{},
		)
		yield* fadeIn
		const row = (name: string) => HtmlLocator.role('checkbox', { name: `Select ${name}` })
		yield* play.click(HtmlLocator.role('button', { name: 'Disabled' }))
		yield* play.expect(row('sodium.jar')).toBeAbsent()

		yield* play.click(HtmlLocator.role('tab', { name: 'Shaders' }))
		yield* play.expect(row('bsl.zip')).toExist()

		yield* play.click(HtmlLocator.role('tab', { name: 'Mods' }))
		yield* play.expect(row('sodium.jar')).toBeAbsent()
		yield* play.click(HtmlLocator.role('button', { name: 'Disabled' }))
		yield* play.expect(row('sodium.jar')).toExist()
	}).pipe(Effect.provide([TestHost.layer(), Reactivity.layer])),
)

it.effect('shows every mod Modrinth knows, and warns before one another needs is deleted', () =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(
			makeHost(
				[
					file('sodium.jar', { project_id: 'Sodium' }),
					file('lithium.jar', { project_id: 'Lithium', version_id: '1.0.0' }),
				],
				'none',
			),
			{},
		)
		yield* fadeIn
		const row = (name: string) => HtmlLocator.role('checkbox', { name: `Select ${name}` })
		yield* play.expect(row('Sodium')).toExist()
		yield* play.expect(row('Lithium')).toExist()

		yield* play.click(row('Sodium'))
		yield* play.click(
			HtmlLocator.role('button', { name: 'Delete' }).pipe(
				Locator.inside(HtmlLocator.role('toolbar')),
			),
		)
		yield* play.expect(HtmlLocator.role('button', { name: 'Delete anyway' })).toExist()
	}).pipe(Effect.provide([TestHost.layer(), Reactivity.layer])),
)
