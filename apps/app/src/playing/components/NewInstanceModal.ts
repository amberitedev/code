import { Desktop } from '@amberite/client-runtime/desktop'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { IconConfig, ImportLauncherType } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { Collapsible } from '@amberite/ui/components/base/Collapsible'
import {
	IconEditorModal,
	randomIcon,
} from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import { InstanceIconPicker } from '@amberite/ui/components/base/InstanceIconPicker'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import FolderSearchIcon from '@modrinth/assets/icons/folder-search.svg?view'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import { Dialog } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Query, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import {
	freshChoice,
	LoaderChoice,
	LoaderFields,
	loaderVersionArg,
	loaderVersionId,
	pickedGameVersion,
} from '../../creation/LoaderFields.ts'
import { PickedProjectCard } from '../../creation/PickedProjectCard.ts'
import { ProjectSearch } from '../../creation/ProjectSearch.ts'
import { TypeStep } from '../../creation/TypeStep.ts'
import { PickModpackFile } from '../../installation/modpack.ts'
import { AppRoute } from '../../routes.ts'
import {
	ChosenIcon,
	NewInstanceRequest,
	NewInstanceTab,
	PickedProject,
	Ticked,
} from '../../shell/new-instance.ts'
import { ActionFailed } from '../commands.ts'
import { drawIconFile, PickIcon, RecentIcons } from '../icons.ts'
import { creationLoaders, defaultInstanceName, projectLoaders } from '../newInstance.ts'
import { GameVersions, LoaderGameVersions, LoaderVersions } from '../versions.ts'

const messages = defineMessages({
	header: { id: 'creation-flow.title.create-instance', defaultMessage: 'Create instance' },
	importHeader: { id: 'creation-flow.title.import-instance', defaultMessage: 'Import instance' },
	nameLabel: { id: 'creation-flow.modal.custom-setup.name.label', defaultMessage: 'Name' },
	namePlaceholder: {
		id: 'creation-flow.modal.custom-setup.name.placeholder',
		defaultMessage: 'Enter instance name',
	},
	create: { id: 'creation-flow.button.create-instance', defaultMessage: 'Create instance' },
	launcherInstances: {
		id: 'creation-flow.modal.import-instance.launcher-instances.title',
		defaultMessage: 'Launcher instances',
	},
	clearAll: { id: 'button.clear-all', defaultMessage: 'Clear all' },
	detecting: {
		id: 'creation-flow.modal.import-instance.detecting-launcher-instances',
		defaultMessage: 'Detecting launcher instances...',
	},
	searchInstance: {
		id: 'creation-flow.modal.import-instance.search.placeholder',
		defaultMessage: 'Search instance name',
	},
	addLauncherPath: {
		id: 'creation-flow.modal.import-instance.launcher-path.add',
		defaultMessage: 'Add launcher path',
	},
	browseLauncherPath: {
		id: 'creation-flow.modal.import-instance.launcher-path.browse',
		defaultMessage: 'Browse for launcher path',
	},
	launcherPathPlaceholder: {
		id: 'creation-flow.modal.import-instance.launcher-path.placeholder',
		defaultMessage: 'Path to launcher...',
	},
	add: { id: 'creation-flow.modal.import-instance.action.add', defaultMessage: 'Add' },
	customLauncher: {
		id: 'creation-flow.modal.import-instance.custom-launcher.name',
		defaultMessage: 'Custom ({pathName})',
	},
	importButton: { id: 'creation-flow.button.import', defaultMessage: 'Import' },
	importCount: {
		id: 'creation-flow.button.import-instances',
		defaultMessage: 'Import {count, plural, one {# instance} other {# instances}}',
	},
	noInstancesTitle: {
		id: 'creation-flow.modal.import-instance.notification.no-instances-found.title',
		defaultMessage: 'No instances found',
	},
	noInstancesText: {
		id: 'creation-flow.modal.import-instance.notification.no-instances-found.text',
		defaultMessage: 'No importable instances were found at the specified path.',
	},
	couldNotCreate: {
		id: 'app.new-instance.failed',
		defaultMessage: 'Could not create the instance',
	},
})

const launchers = [
	'MultiMC',
	'GDLauncher',
	'ATLauncher',
	'Curseforge',
	'PrismLauncher',
] as const satisfies ReadonlyArray<ImportLauncherType>

const lastSegment = (path: string) => path.split(/[\\/]/).findLast((part) => part !== '') ?? path

/** A launcher folder with instances in it, which the import stage lists. */
const ImportSource = Schema.Struct({
	name: Schema.String,
	launcherType: ImportLauncherType,
	basePath: Schema.String,
	instances: Schema.Array(Schema.String),
})
type ImportSource = typeof ImportSource.Type

/** The source's instances that the search leaves. */
const matching = ({ instances }: ImportSource, search: string) => {
	const query = search.trim().toLowerCase()
	return query === '' ? instances : instances.filter((name) => name.toLowerCase().includes(query))
}

/** Every launcher whose default folder exists and has instances in it. */
class DetectedLaunchers extends Query.Service<DetectedLaunchers>()('playing/DetectedLaunchers', {
	success: Schema.Array(ImportSource),
	staleTime: '0 millis',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				Effect.forEach(
					launchers,
					(launcherType) =>
						Effect.gen(function* () {
							const basePath = yield* desktop.GetDefaultLauncherPath({ launcherType })
							if (basePath === null) return []
							const instances = yield* desktop.ListImportableInstances({ launcherType, basePath })
							return instances.length === 0
								? []
								: [{ name: launcherType, launcherType, basePath, instances }]
						}).pipe(
							Effect.catchCause((cause) =>
								Effect.as(Effect.logWarning('Could not read a launcher', cause), []),
							),
						),
					{ concurrency: 'unbounded' },
				).pipe(Effect.map((found) => found.flat())),
		),
	)
}

const draw = (fs: FileSystem.FileSystem, config: IconConfig, symbolAsset: string) =>
	Effect.map(
		drawIconFile(fs, config, symbolAsset),
		(path) => ({ path, config }) satisfies ChosenIcon,
	)

/** A random generated icon, drawn to a file. Answers null when there is none to pick. */
class RandomizeIcon extends Command.Service<RandomizeIcon>()('playing/RandomizeIcon', {
	args: { current: Schema.NullOr(IconConfig) },
	success: Schema.NullOr(ChosenIcon),
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(FileSystem.FileSystem, (fs) => ({ current }) => {
			const icon = randomIcon(current)
			return icon === undefined ? Effect.succeed(null) : draw(fs, icon.config, icon.symbolAsset)
		}),
	)
}

/** Draws an icon made in the icon editor to a file. */
class DrawIcon extends Command.Service<DrawIcon>()('playing/DrawIcon', {
	args: { config: IconConfig, symbolAsset: Schema.String },
	success: ChosenIcon,
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			FileSystem.FileSystem,
			(fs) =>
				({ config, symbolAsset }) =>
					draw(fs, config, symbolAsset),
		),
	)
}

/** A folder the user picks, or null when none was picked. */
class PickFolder extends Command.Service<PickFolder>()('playing/PickFolder', {
	success: Schema.NullOr(Schema.String),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Dialog.Dialog,
			(dialog) => () => Effect.map(dialog.openDirectory(), (path) => path ?? null),
		),
	)
}

/** The instances to import from a launcher folder the user typed. The engine guesses its launcher. */
class CheckLauncherPath extends Command.Service<CheckLauncherPath>()('playing/CheckLauncherPath', {
	args: { path: Schema.String },
	success: ImportSource,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ path }) =>
					desktop.ListImportableInstances({ launcherType: 'Unknown', basePath: path }).pipe(
						Effect.catchCause(() => Effect.succeed([])),
						Effect.map((instances) => ({
							name: lastSegment(path),
							launcherType: 'Unknown' as const,
							basePath: path,
							instances,
						})),
					),
		),
	)
}

/** Opens Browse on modpacks, where the old flow sent "Start from a mod or modpack". */
class GoToBrowse extends Command.Service<GoToBrowse>()('playing/GoToBrowse', {}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Router.Router,
			(router) => () =>
				router
					.navigate(AppRoute.Browse.href({ params: { projectType: 'modpack' } }))
					.pipe(Effect.asVoid),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	WentTo: { tab: NewInstanceTab },
	PickedProject: { project: PickedProject },
	ClickedBrowse: {},
	ChangedName: { name: Schema.String },
	ChangedLoader: { choice: LoaderChoice },
	ClickedUploadIcon: {},
	ClickedRandomizeIcon: {},
	ClickedRemoveIcon: {},
	ToggledIconEditor: { open: Schema.Boolean },
	SavedIcon: { config: IconConfig, symbolAsset: Schema.String },
	GotIcon: { icon: Schema.NullOr(ChosenIcon) },
	ClickedCreate: {},
	ClickedPickFile: {},
	PickedFile: { path: Schema.NullOr(Schema.String) },
	CheckedLauncherPath: { source: ImportSource },
	ClickedBrowseLauncher: {},
	PickedFolder: { path: Schema.NullOr(Schema.String) },
	TypedLauncherPath: { text: Schema.String },
	ClickedAddLauncherPath: {},
	ShowedAddPath: {},
	SearchedImport: { text: Schema.String },
	ToggledExpanded: { basePath: Schema.String },
	ToggledImport: { ticked: Ticked },
	ToggledLauncher: { basePath: Schema.String, on: Schema.Boolean },
	ClearedImport: {},
	ClickedImport: {},
	Failed: { reason: Schema.String },
	RequestedHide: {},
})

const NewInstanceModalEvents = UiSchema.TaggedEnum({
	Closed: {},
	/** What to make. The shell makes it, so it goes on after this dialog closes. */
	Create: { request: NewInstanceRequest },
})

const Model = Schema.Struct({
	tab: NewInstanceTab,
	/** The project the search picked, which this instance starts from. */
	project: Schema.NullOr(PickedProject),
	name: Schema.String,
	loader: LoaderChoice,
	icon: Schema.NullOr(ChosenIcon),
	iconEditor: Schema.Boolean,
	importSearch: Schema.String,
	collapsed: Schema.Array(Schema.String),
	/** What was folded before the search opened every launcher with a match. */
	collapsedBeforeSearch: Schema.NullOr(Schema.Array(Schema.String)),
	importing: Schema.Array(Ticked),
	customSources: Schema.Array(ImportSource),
	addingPath: Schema.Boolean,
	newPath: Schema.String,
})
type Model = typeof Model.Type

const fresh = (tab: NewInstanceTab): Model => ({
	tab,
	project: null,
	name: '',
	loader: freshChoice('fabric'),
	icon: null,
	iconEditor: false,
	importSearch: '',
	collapsed: [],
	collapsedBeforeSearch: null,
	importing: [],
	customSources: [],
	addingPath: false,
	newPath: '',
})

const sameTick = (a: Ticked, b: Ticked) => a.basePath === b.basePath && a.folder === b.folder

type Detected = AsyncResult.AsyncResult<ReadonlyArray<ImportSource>>

const sourcesOf = ({ customSources }: Pick<Model, 'customSources'>, detected: Detected) => [
	...AsyncResult.getOrElse(detected, (): ReadonlyArray<ImportSource> => []),
	...customSources,
]

/** The loaders a project can run on; with none named, any. */
const loadersFor = (project: PickedProject | null) => {
	const named = projectLoaders.filter((loader) => project?.loaders.includes(loader))
	return named.length === 0 ? creationLoaders : named
}

/** The custom setup of a project, on its newest release and first loader. */
const withProject = (project: PickedProject) => ({
	tab: 'custom-setup' as const,
	project,
	name: project.title,
	loader: freshChoice(
		projectLoaders.find((loader) => project.loaders.includes(loader)) ?? 'fabric',
	),
})

/** What the loader step offers, from this dialog's queries. */
const offerOf = (
	{ project }: Pick<Model, 'project'>,
	queries: Pick<Parameters<typeof pickedGameVersion>[1], 'gameVersions' | 'loaderGameVersions'>,
) => ({
	gameVersions: queries.gameVersions,
	loaderGameVersions: queries.loaderGameVersions,
	projectVersions: project?.gameVersions ?? [],
	server: false,
})

const namesOf = (instances: AsyncResult.AsyncResult<ReadonlyArray<{ readonly name: string }>>) =>
	AsyncResult.getOrElse(instances, () => []).map(({ name }) => name)

/** The game version to create with, or `undefined` while the setup is not complete. */
const readyGameVersion = (
	model: Pick<Model, 'project' | 'loader'>,
	queries: Parameters<typeof offerOf>[1] & {
		readonly loaderVersions: Parameters<typeof loaderVersionId>[1]
	},
) =>
	model.loader.loader === 'vanilla' ||
	model.project !== null ||
	loaderVersionId(model.loader, queries.loaderVersions) !== null
		? pickedGameVersion(model.loader, offerOf(model, queries))
		: undefined

/**
 * The old creation flow for an instance: choose how to start (search a project, a custom loader and
 * game version, an `.mrpack`, or another launcher's instances), then set it up. Each way installs in
 * the background, as a workflow the downloads show, so the modal closes as it starts.
 */
const NewInstanceModalNoDeps = Html.component({
	name: 'NewInstanceModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		tab: NewInstanceTab,
	}),
	model: Model,
	message: Message,
	events: NewInstanceModalEvents,
	reads: { intl: I18n },
	queries: {
		gameVersions: { query: GameVersions, args: () => ({}) },
		loaderGameVersions: {
			query: LoaderGameVersions,
			args: ({ model }) =>
				model.loader.loader === 'vanilla' ? undefined : { loader: model.loader.loader },
		},
		loaderVersions: {
			query: LoaderVersions,
			args: ({ model, queries }) => {
				const { loader } = model.loader
				const gameVersion = pickedGameVersion(model.loader, offerOf(model, queries))
				return loader === 'vanilla' || model.project !== null || gameVersion === undefined
					? undefined
					: { loader, gameVersion }
			},
		},
		instances: { query: LocalInstances, args: () => ({}) },
		detected: {
			query: DetectedLaunchers,
			args: ({ model }) => (model.tab === 'import-instance' ? {} : undefined),
		},
		recentIcons: { query: RecentIcons, args: () => ({}) },
	},
}).make({
	init: ({ props }) => fresh(props.tab),
	update: {
		// The old stage drew a random icon each time it opened.
		WentTo: ($, { tab }) =>
			tab === 'custom-setup'
				? // Without what was picked in the search and backed out of, as in Modrinth.
					$.evolve(
						$.model.project === null
							? { tab }
							: { tab, project: null, name: '', loader: freshChoice('fabric') },
					).run(
						RandomizeIcon.make({ current: $.model.icon?.config ?? null }).pipe(
							Command.match({
								onSuccess: (icon) => Message.GotIcon({ icon }),
								onFailure: (error) => Message.Failed({ reason: error.reason }),
							}),
						),
					)
				: $.evolve({ tab, addingPath: false, newPath: '' }),
		PickedProject: ($, { project }) => {
			if (project.projectType === 'modpack')
				return $.emit(
					NewInstanceModalEvents.Create({
						request: { _tag: 'Modpack', projectId: project.projectId },
					}),
				).emit(NewInstanceModalEvents.Closed())
			return $.evolve(withProject(project)).run(
				RandomizeIcon.make({ current: null }).pipe(
					Command.match({
						onSuccess: (icon) => Message.GotIcon({ icon }),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			)
		},
		ClickedBrowse: ($) => $.run(GoToBrowse.make().pipe(Command.map(() => Message.RequestedHide()))),
		ChangedName: ($, { name }) => $.evolve({ name }),
		ChangedLoader: ($, { choice }) => $.evolve({ loader: choice }),
		ClickedUploadIcon: ($) =>
			$.run(
				PickIcon.make().pipe(
					Command.map((path) =>
						Message.GotIcon({ icon: path === null ? null : { path, config: null } }),
					),
				),
			),
		ClickedRandomizeIcon: ($) =>
			$.run(
				RandomizeIcon.make({ current: $.model.icon?.config ?? null }).pipe(
					Command.match({
						onSuccess: (icon) => Message.GotIcon({ icon }),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			),
		ClickedRemoveIcon: ($) => $.evolve({ icon: null }),
		ToggledIconEditor: ($, { open }) => $.evolve({ iconEditor: open }),
		SavedIcon: ($, { config, symbolAsset }) =>
			$.run(
				DrawIcon.make({ config, symbolAsset }).pipe(
					Command.match({
						onSuccess: (icon) => Message.GotIcon({ icon }),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			),
		// No icon means none was picked, so the current one stays.
		GotIcon: ($, { icon }) => (icon === null ? $.model : $.evolve({ icon, iconEditor: false })),
		ClickedCreate: ($) => {
			const { loader, project } = $.model
			const gameVersion = readyGameVersion($.model, $.queries)
			if (gameVersion === undefined) return $.model
			const name =
				$.model.name.trim() ||
				(project?.title ??
					defaultInstanceName(loader.loader, gameVersion, namesOf($.queries.instances)))
			return $.emit(
				NewInstanceModalEvents.Create({
					request: {
						_tag: 'Custom',
						name,
						gameVersion,
						loader: loader.loader,
						loaderVersion:
							project !== null && loader.loader !== 'vanilla'
								? 'latest'
								: loaderVersionArg(loader, $.queries.loaderVersions),
						icon: $.model.icon,
						project,
					},
				}),
			).emit(NewInstanceModalEvents.Closed())
		},
		ClickedPickFile: ($) =>
			$.run(PickModpackFile.make().pipe(Command.map((path) => Message.PickedFile({ path })))),
		PickedFile: ($, { path }) =>
			path === null
				? $.model
				: $.emit(
						NewInstanceModalEvents.Create({
							request: { _tag: 'ModpackFile', path, confirmed: null },
						}),
					).emit(NewInstanceModalEvents.Closed()),
		ClickedBrowseLauncher: ($) =>
			$.run(PickFolder.make().pipe(Command.map((path) => Message.PickedFolder({ path })))),
		PickedFolder: ($, { path }) => (path === null ? $.model : $.evolve({ newPath: path })),
		TypedLauncherPath: ($, { text }) => $.evolve({ newPath: text }),
		ShowedAddPath: ($) => $.evolve({ addingPath: true }),
		ClickedAddLauncherPath: ($) => {
			const path = $.model.newPath.trim()
			return path === '' ||
				sourcesOf($.model, $.queries.detected).some(({ basePath }) => basePath === path)
				? $.model
				: $.run(
						CheckLauncherPath.make({ path }).pipe(
							Command.map((source) => Message.CheckedLauncherPath({ source })),
						),
					)
		},
		CheckedLauncherPath: ($, { source }) =>
			source.instances.length > 0
				? $.evolve({
						customSources: (sources) => [...sources, source],
						newPath: '',
						addingPath: false,
					})
				: $.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.noInstancesTitle),
								text: $.reads.intl.formatMessage(messages.noInstancesText),
								type: 'error',
							},
						}),
					),
		SearchedImport: ($, { text }) => {
			const { collapsed, collapsedBeforeSearch } = $.model
			if (text.trim() === '')
				return $.evolve({
					importSearch: text,
					collapsed: collapsedBeforeSearch ?? collapsed,
					collapsedBeforeSearch: null,
				})
			const found = sourcesOf($.model, $.queries.detected)
				.filter((source) => matching(source, text).length > 0)
				.map(({ basePath }) => basePath)
			return $.evolve({
				importSearch: text,
				collapsed: collapsed.filter((basePath) => !found.includes(basePath)),
				collapsedBeforeSearch: collapsedBeforeSearch ?? collapsed,
			})
		},
		ToggledExpanded: ($, { basePath }) =>
			$.evolve({
				collapsed: $.model.collapsed.includes(basePath)
					? $.model.collapsed.filter((each) => each !== basePath)
					: [...$.model.collapsed, basePath],
			}),
		ToggledImport: ($, { ticked }) =>
			$.evolve({
				importing: $.model.importing.some((each) => sameTick(each, ticked))
					? $.model.importing.filter((each) => !sameTick(each, ticked))
					: [...$.model.importing, ticked],
			}),
		ToggledLauncher: ($, { basePath, on }) => {
			const source = sourcesOf($.model, $.queries.detected).find(
				(each) => each.basePath === basePath,
			)
			if (source === undefined) return $.model
			const shown = matching(source, $.model.importSearch)
			const others = $.model.importing.filter(
				(each) => each.basePath !== basePath || !shown.includes(each.folder),
			)
			return $.evolve({
				importing: on
					? [
							...others,
							...shown.map((folder) => ({
								basePath,
								launcherType: source.launcherType,
								folder,
							})),
						]
					: others,
			})
		},
		ClearedImport: ($) => $.evolve({ importing: [] }),
		ClickedImport: ($) =>
			$.model.importing.length === 0
				? $.model
				: $.emit(
						NewInstanceModalEvents.Create({
							request: { _tag: 'Import', picked: $.model.importing },
						}),
					).emit(NewInstanceModalEvents.Closed()),
		Failed: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.couldNotCreate),
						text: reason,
						type: 'error',
					},
				}),
			),
		RequestedHide: ($) => $.emit(NewInstanceModalEvents.Closed()),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const label = (text: string) => h.span.class('font-semibold text-contrast').children(text)

		const typeBody = () =>
			TypeStep(h, {
				intl,
				title: 'instanceTitle',
				search: ProjectSearch(h, {
					key: 'search',
					props: { server: false },
					onEmit: { Picked: ({ project }) => Message.PickedProject({ project }) },
				}),
				options: [
					['custom', Message.WentTo({ tab: 'custom-setup' })],
					['browse', Message.ClickedBrowse()],
					['upload', Message.ClickedPickFile()],
					['import', Message.WentTo({ tab: 'import-instance' })],
				],
				picking: h.isRunning(PickModpackFile),
			})

		const customBody = () => {
			const { project, icon } = model
			const supported = loadersFor(project)
			const offer = offerOf(model, h.queries)
			const version = pickedGameVersion(model.loader, offer)
			const placeholder =
				version === undefined
					? intl.formatMessage(messages.namePlaceholder)
					: defaultInstanceName(model.loader.loader, version, namesOf(h.queries.instances))
			return h.div.class('flex flex-col gap-6').children(
				project !== null && PickedProjectCard(h, { intl, project }),
				InstanceIconPicker(h, {
					intl,
					picture: InstanceIcon(h, {
						props: {
							instanceId: 'new-instance',
							name: '',
							iconPath: icon?.path ?? null,
							size: '100%',
							noShadow: true,
						},
					}),
					randomizing: h.isRunning(RandomizeIcon),
					onUpload: Message.ClickedUploadIcon(),
					onRemove: icon === null ? undefined : Message.ClickedRemoveIcon(),
					onRandomize: Message.ClickedRandomizeIcon(),
					onCustomize: Message.ToggledIconEditor({ open: true }),
				}),
				h.div.class('flex flex-col gap-2').children(
					label(intl.formatMessage(messages.nameLabel)),
					Input(h, {
						key: 'name',
						value: model.name,
						placeholder,
						onInput: (value) => Message.ChangedName({ name: String(value ?? '') }),
					}),
				),
				LoaderFields(h, {
					intl,
					choice: model.loader,
					offer,
					loaders: supported,
					supported,
					loaderVersions: h.queries.loaderVersions,
					picksLoaderVersion: project === null,
					onChange: (choice) => Message.ChangedLoader({ choice }),
				}),
			)
		}

		const importBody = () => {
			const detected = h.queries.detected
			const sources = sourcesOf(model, detected)
			const visible = sources.filter((source) => matching(source, model.importSearch).length > 0)
			const isTicked = (source: ImportSource, folder: string) =>
				model.importing.some((each) => each.basePath === source.basePath && each.folder === folder)
			return h.div.class('flex flex-col gap-2').children(
				h.div.class('flex items-center justify-between').children(
					label(intl.formatMessage(messages.launcherInstances)),
					Button(h, { type: 'quiet', size: 'xs' })
						.class('!h-6', model.importing.length === 0 && 'invisible')
						.on('click', Message.ClearedImport())
						.children(intl.formatMessage(messages.clearAll)),
				),
				AsyncResult.isInitial(detected)
					? h.div
							.class('flex items-center justify-center py-8 text-sm text-secondary')
							.children(intl.formatMessage(messages.detecting))
					: h.div.class('flex flex-col gap-2').children(
							sources.length > 0 &&
								Input(h, {
									key: 'import-search',
									value: model.importSearch,
									icon: SearchIcon,
									placeholder: intl.formatMessage(messages.searchInstance),
									onInput: (value) => Message.SearchedImport({ text: String(value ?? '') }),
								}),
							visible.length > 0 &&
								h.div.class('flex flex-col gap-2').children(
									visible.map((source) => {
										const shown = matching(source, model.importSearch)
										const count = shown.filter((folder) => isTicked(source, folder)).length
										const open = !model.collapsed.includes(source.basePath)
										return h.div
											.key(source.basePath)
											.class(
												'card-surface flex flex-col overflow-clip rounded-[20px] bg-transparent shadow-none',
											)
											.children(
												h.button
													.attrs({ type: 'button', 'aria-expanded': open ? 'true' : 'false' })
													.class(
														'flex w-full cursor-pointer items-center gap-3 border-none bg-surface-3 p-3 text-left transition-colors',
													)
													.on('click', Message.ToggledExpanded({ basePath: source.basePath }))
													.children(
														ChevronRightIcon(h).class(
															'size-5 shrink-0 text-secondary transition-transform',
															open && 'rotate-90',
														),
														Checkbox(h, {
															key: `all:${source.basePath}`,
															value: count === shown.length,
															indeterminate: count > 0 && count < shown.length,
															onInput: (on) =>
																Message.ToggledLauncher({ basePath: source.basePath, on }),
														}),
														label(
															source.launcherType === 'Unknown'
																? intl.formatMessage(messages.customLauncher, {
																		pathName: source.name,
																	})
																: source.name,
														),
													),
												Collapsible(h, {
													key: `list:${source.basePath}`,
													props: { collapsed: !open },
													slots: {
														body: h.div.class('flex flex-col').children(
															shown.map((folder, index) =>
																h.div
																	.key(folder)
																	.class(
																		'flex items-center gap-3 border-0 border-t border-solid border-surface-4 py-3 pr-3 pl-11',
																		index % 2 === 0 ? 'bg-surface-2' : 'bg-surface-1.5',
																	)
																	.children(
																		Checkbox(h, {
																			key: `one:${source.basePath}:${folder}`,
																			value: isTicked(source, folder),
																			onInput: () =>
																				Message.ToggledImport({
																					ticked: {
																						basePath: source.basePath,
																						launcherType: source.launcherType,
																						folder,
																					},
																				}),
																		}),
																		h.span.class('text-sm').children(folder),
																	),
															),
														),
													},
												}),
											)
									}),
								),
							model.addingPath
								? h.div.class('flex items-center gap-2').children(
										IconButton(h, { label: intl.formatMessage(messages.browseLauncherPath) })
											.on('click', Message.ClickedBrowseLauncher())
											.children(FolderSearchIcon(h)),
										Input(h, {
											key: 'launcher-path',
											value: model.newPath,
											wrapperClass: 'flex-1',
											placeholder: intl.formatMessage(messages.launcherPathPlaceholder),
											onInput: (value) => Message.TypedLauncherPath({ text: String(value ?? '') }),
										}),
										Button(h, { disabled: model.newPath.trim() === '' })
											.on('click', Message.ClickedAddLauncherPath())
											.children(intl.formatMessage(messages.add)),
									)
								: Button(h, {})
										.class('w-full')
										.on('click', Message.ShowedAddPath())
										.children(intl.formatMessage(messages.addLauncherPath)),
						),
			)
		}

		return NewModal(h, {
			props: {
				open: h.props.open,
				width: '560px',
				scrollable: true,
				maxContentHeight: '72vh',
				// The first stage has no buttons, but keeps the old flow's footer space below its list.
				hasActions: true,
			},
			onEmit: { Hide: () => Message.RequestedHide(), AfterHide: () => undefined },
			slots: {
				// The old create flow's title, smaller than a plain modal's.
				title: h.span
					.class('text-lg font-bold text-contrast sm:text-xl')
					.children(
						intl.formatMessage(
							model.tab === 'import-instance' ? messages.importHeader : messages.header,
						),
					),
				body: h.div.children(
					model.tab === 'setup-type'
						? typeBody()
						: model.tab === 'custom-setup'
							? customBody()
							: importBody(),
					IconEditorModal(h, {
						props: {
							open: model.iconEditor,
							config: model.icon?.config ?? null,
							recents: AsyncResult.isSuccess(h.queries.recentIcons)
								? h.queries.recentIcons.value
								: [],
							saving: h.isRunning(DrawIcon),
						},
						onEmit: {
							Save: ({ config, symbolAsset }) => Message.SavedIcon({ config, symbolAsset }),
							Hide: () => Message.ToggledIconEditor({ open: false }),
						},
					}),
				),
				actions:
					model.tab !== 'setup-type' &&
					h.div.class('mt-4 flex flex-col justify-end gap-2 sm:flex-row').children(
						Button(h, { type: 'outlined' })
							.on('click', Message.WentTo({ tab: 'setup-type' }))
							.children(LeftArrowIcon(h), intl.formatMessage(commonMessages.backButton)),
						model.tab === 'custom-setup'
							? Button(h, {
									type: 'colored',
									color: 'brand',
									disabled: readyGameVersion(model, h.queries) === undefined,
								})
									.on('click', Message.ClickedCreate())
									.children(PlusIcon(h), intl.formatMessage(messages.create))
							: Button(h, {
									type: 'colored',
									color: 'brand',
									disabled: model.importing.length === 0,
								})
									.on('click', Message.ClickedImport())
									.children(
										DownloadIcon(h),
										model.importing.length > 0
											? intl.formatMessage(messages.importCount, { count: model.importing.length })
											: intl.formatMessage(messages.importButton),
									),
					),
			},
		})
	},
})

export const NewInstanceModal = NewInstanceModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			GameVersions.layer,
			LoaderGameVersions.layer,
			LoaderVersions.layer,
			LocalInstances.layer,
			DetectedLaunchers.layer,
			RecentIcons.layer,
			RandomizeIcon.layer,
			DrawIcon.layer,
			PickIcon.layer,
			PickFolder.layer,
			PickModpackFile.layer,
			CheckLauncherPath.layer,
			GoToBrowse.layer,
		),
	),
)
