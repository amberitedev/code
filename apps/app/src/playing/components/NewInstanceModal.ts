import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { SearchProjects } from '@amberite/client-runtime/queries/modrinth'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { IconConfig, ImportLauncherType, ModLoader } from '@amberite/contracts/engine'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { BigOptionButton } from '@amberite/ui/components/base/BigOptionButton'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { Chips } from '@amberite/ui/components/base/Chips'
import { Collapsible } from '@amberite/ui/components/base/Collapsible'
import {
	IconEditorModal,
	randomIcon,
} from '@amberite/ui/components/base/icon-editor-modal/IconEditorModal'
import { renderIcon } from '@amberite/ui/components/base/icon-editor-modal/render-icon'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { SearchableCombobox } from '@amberite/ui/components/base/SearchableCombobox'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { ProjectCombobox } from '@amberite/ui/components/project/ProjectCombobox'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import BoxesIcon from '@modrinth/assets/icons/boxes.svg?view'
import BoxImportIcon from '@modrinth/assets/icons/box-import.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import CompassIcon from '@modrinth/assets/icons/compass.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import FolderSearchIcon from '@modrinth/assets/icons/folder-search.svg?view'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import PaletteIcon from '@modrinth/assets/icons/palette.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { Dialog } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Query, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { anyOf } from '../../browse/BrowseFilters.ts'
import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { ModpackAlreadyInstalledModal } from '../../content/components/ModpackAlreadyInstalledModal.ts'
import { AlreadyInstalled, InstallModpack, loadersOf } from '../../content/install.ts'
import { AppRoute } from '../../routes.ts'
import { ActionFailed, newInstanceId } from '../commands.ts'
import { RecentIcons } from '../icons.ts'
import { newInstanceLoaders, offeredGameVersions } from '../newInstance.ts'
import { GameVersions, LoaderGameVersions, LoaderVersions } from '../versions.ts'

const messages = defineMessages({
	header: { id: 'creation-flow.title.create-instance', defaultMessage: 'Create instance' },
	importHeader: { id: 'creation-flow.title.import-instance', defaultMessage: 'Import instance' },
	knownProject: {
		id: 'creation-flow.modal.project.known-project.prompt',
		defaultMessage: 'Already know what you want to play?',
	},
	searchProject: {
		id: 'creation-flow.modal.project.search.placeholder',
		defaultMessage: 'Search mods, modpacks, and more...',
	},
	noResults: {
		id: 'creation-flow.modal.project.search.no-results',
		defaultMessage: 'No results found',
	},
	typeTitle: {
		id: 'creation-flow.modal.setup-type.title.instance',
		defaultMessage: 'Choose instance type',
	},
	customTitle: {
		id: 'creation-flow.modal.setup-type.option.custom-setup.title',
		defaultMessage: 'Custom setup',
	},
	customDescription: {
		id: 'creation-flow.modal.setup-type.option.custom-setup.description',
		defaultMessage: 'Start from scratch by picking a loader and game version.',
	},
	modpackBaseTitle: {
		id: 'creation-flow.modal.setup-type.option.modpack-base.title',
		defaultMessage: 'Start from a mod or modpack',
	},
	modpackBaseDescription: {
		id: 'creation-flow.modal.setup-type.option.modpack-base.description',
		defaultMessage: 'Choose a project and we’ll use its latest version.',
	},
	uploadTitle: {
		id: 'creation-flow.modal.setup-type.option.upload-modpack.title',
		defaultMessage: 'Upload a modpack',
	},
	uploadDescription: {
		id: 'creation-flow.modal.setup-type.option.upload-modpack.description',
		defaultMessage: 'Install a modpack from an .mrpack file on your device.',
	},
	importTitle: {
		id: 'creation-flow.modal.setup-type.option.import-instance.title',
		defaultMessage: 'Import instance',
	},
	importDescription: {
		id: 'creation-flow.modal.setup-type.option.import-instance.description',
		defaultMessage: 'Import an instance from Prism, CurseForge, or similar.',
	},
	uploadIcon: { id: 'creation-flow.modal.custom-setup.icon.select', defaultMessage: 'Upload' },
	randomizeIcon: {
		id: 'creation-flow.modal.custom-setup.icon.randomize',
		defaultMessage: 'Randomize',
	},
	customizeIcon: {
		id: 'creation-flow.modal.custom-setup.icon.customize',
		defaultMessage: 'Customize',
	},
	nameLabel: { id: 'creation-flow.modal.custom-setup.name.label', defaultMessage: 'Name' },
	namePlaceholder: {
		id: 'creation-flow.modal.custom-setup.name.placeholder',
		defaultMessage: 'Enter instance name',
	},
	loaderLabel: { id: 'creation-flow.modal.custom-setup.loader.label', defaultMessage: 'Loader' },
	noVersions: {
		id: 'creation-flow.modal.custom-setup.options.no-versions-available',
		defaultMessage: 'No versions available',
	},
	selectGameVersion: {
		id: 'creation-flow.modal.custom-setup.game-version.placeholder',
		defaultMessage: 'Select game version',
	},
	searchGameVersion: {
		id: 'creation-flow.modal.custom-setup.game-version.search-placeholder',
		defaultMessage: 'Search game version...',
	},
	loaderVersionLabel: {
		id: 'creation-flow.modal.custom-setup.loader-version.label',
		defaultMessage: 'Loader version',
	},
	selectLoaderVersion: {
		id: 'creation-flow.modal.custom-setup.loader-version.placeholder',
		defaultMessage: 'Select loader version',
	},
	searchLoaderVersion: {
		id: 'creation-flow.modal.custom-setup.loader-version.search-placeholder',
		defaultMessage: 'Search loader version...',
	},
	stable: {
		id: 'creation-flow.modal.custom-setup.loader-version-type.stable',
		defaultMessage: 'Stable',
	},
	latest: {
		id: 'creation-flow.modal.custom-setup.loader-version-type.latest',
		defaultMessage: 'Latest',
	},
	other: {
		id: 'creation-flow.modal.custom-setup.loader-version-type.other',
		defaultMessage: 'Other',
	},
	noStable: {
		id: 'creation-flow.modal.custom-setup.loader-version-type.none',
		defaultMessage: 'No such versions available',
	},
	versionsFailed: {
		id: 'app.new-instance.versions-failed',
		defaultMessage: 'Could not load the game versions. Check your connection.',
	},
	create: { id: 'creation-flow.button.create-instance', defaultMessage: 'Create instance' },
	launcherInstances: {
		id: 'creation-flow.modal.import-instance.launcher-instances.title',
		defaultMessage: 'Launcher instances',
	},
	clearAll: {
		id: 'creation-flow.modal.import-instance.selection.clear-all',
		defaultMessage: 'Clear all',
	},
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
	started: { id: 'app.new-instance.started', defaultMessage: 'Installing {name}' },
	couldNotCreate: {
		id: 'app.new-instance.failed',
		defaultMessage: 'Could not create the instance',
	},
	removeIcon: { id: 'creation-flow.modal.custom-setup.icon.remove', defaultMessage: 'Remove icon' },
})

/**
 * The creation flow's stages, as the old instance flow had them: choose how to start, import from
 * another launcher, or pick a loader and game version.
 */
export const NewInstanceTab = Schema.Literals(['setup-type', 'import-instance', 'custom-setup'])
export type NewInstanceTab = typeof NewInstanceTab.Type

const launchers = ImportLauncherType.literals.filter((launcher) => launcher !== 'Unknown')

const failed = (error: { readonly message: string }) => new ActionFailed({ reason: error.message })

const lastSegment = (path: string) => path.split(/[\\/]/).findLast((part) => part !== '') ?? path

/** A launcher folder with instances in it, which the import stage lists. */
const ImportSource = Schema.Struct({
	name: Schema.String,
	launcherType: ImportLauncherType,
	basePath: Schema.String,
	instances: Schema.Array(Schema.String),
})

/**
 * Every launcher's default folder that exists, and each of `custom`, with the instances found in
 * them. The engine guesses a custom folder's launcher. Folders with no instances are left out.
 */
class DetectedLaunchers extends Query.Service<DetectedLaunchers>()('playing/DetectedLaunchers', {
	args: { custom: Schema.Array(Schema.String) },
	success: Schema.Array(ImportSource),
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => ({ custom }) => {
			const instancesAt = (launcherType: ImportLauncherType, basePath: string) =>
				desktop
					.ListImportableInstances({ launcherType, basePath })
					.pipe(Effect.catchTags({ LauncherFolderUnreadable: () => Effect.succeed([]) }))
			const defaults = Effect.forEach(
				launchers,
				(launcherType) =>
					Effect.gen(function* () {
						const basePath = yield* desktop.GetDefaultLauncherPath({ launcherType })
						if (basePath === null) return []
						const instances = yield* instancesAt(launcherType, basePath)
						return [{ name: launcherType, launcherType, basePath, instances }]
					}),
				{ concurrency: 'unbounded' },
			)
			const customs = Effect.forEach(
				custom,
				(basePath) =>
					Effect.map(instancesAt('Unknown', basePath), (instances) => ({
						name: lastSegment(basePath),
						launcherType: 'Unknown' as const,
						basePath,
						instances,
					})),
				{ concurrency: 'unbounded' },
			)
			return Effect.all([defaults, customs]).pipe(
				Effect.map(([found, extra]) =>
					[...found.flat(), ...extra].filter((source) => source.instances.length > 0),
				),
				Effect.orDie,
			)
		}),
	)
}

/** Waits for typing to pause; a newer keystroke cancels the wait. */
class ProjectSearchDebounce extends Command.Service<ProjectSearchDebounce>()(
	'playing/ProjectSearchDebounce',
	{ args: { text: Schema.String }, mode: 'switch' },
) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.sleep('250 millis')))
}

/** What a project picked in the search needs, to be installed into the instance made for it. */
const PickedProject = Schema.Struct({
	projectId: Schema.String,
	versionId: Schema.String,
	title: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	projectType: Schema.String,
	loaders: Schema.Array(ModLoader),
	gameVersions: Schema.Array(Schema.String),
})
type PickedProject = typeof PickedProject.Type

const LoaderVersionType = Schema.Literals(['stable', 'latest', 'other'])
type LoaderVersionType = typeof LoaderVersionType.Type
const NO_STABLE: ReadonlyArray<LoaderVersionType> = ['stable']

/** The icon file the new instance gets, and the editor settings when it was generated. */
const ChosenIcon = Schema.Struct({ path: Schema.String, config: Schema.NullOr(IconConfig) })
type ChosenIcon = typeof ChosenIcon.Type

/** Draws a generated icon into a file the engine copies as the new instance's icon. */
const draw = Effect.fn('NewInstance.draw')(function* (
	fs: FileSystem.FileSystem,
	config: IconConfig,
	symbolAsset: string,
) {
	const image = yield* Effect.tryPromise({
		try: async () => new Uint8Array(await (await renderIcon(config, symbolAsset)).arrayBuffer()),
		catch: () => new ActionFailed({ reason: 'Could not draw the icon.' }),
	})
	const path = yield* fs.makeTempFile({ suffix: '.png' }).pipe(Effect.mapError(failed))
	yield* fs.writeFile(path, image).pipe(Effect.mapError(failed))
	return { path, config } satisfies ChosenIcon
})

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

/** An image the user picks as the icon, or null when none was picked. */
class PickIcon extends Command.Service<PickIcon>()('playing/PickNewInstanceIcon', {
	success: Schema.NullOr(ChosenIcon),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Dialog.Dialog,
			(dialog) => () =>
				dialog
					.openFile({
						filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
					})
					.pipe(Effect.map((path) => (path === undefined ? null : { path, config: null }))),
		),
	)
}

const contentTypeOf = (projectType: string) =>
	(['mod', 'plugin', 'datapack', 'resourcepack', 'shader'] as const).find(
		(type) => type === projectType,
	) ?? 'mod'

/**
 * Makes the instance. A project picked in the search is installed into it once it exists, which
 * waits for Minecraft and the loader to install first.
 */
class CreateInstance extends Command.Service<CreateInstance>()('playing/CreateInstance', {
	args: {
		name: Schema.String,
		gameVersion: Schema.String,
		loader: ModLoader,
		loaderVersion: Schema.NullOr(Schema.String),
		icon: Schema.NullOr(ChosenIcon),
		project: Schema.NullOr(PickedProject),
	},
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ name, gameVersion, loader, loaderVersion, icon, project }) => {
					const instanceId = newInstanceId()
					const payload = {
						instanceId,
						name,
						gameVersion,
						loader,
						loaderVersion,
						iconPath: icon?.path ?? null,
						iconConfig: icon?.config ?? null,
						link: null,
					}
					return Effect.gen(function* () {
						if (project === null) {
							yield* engine.CreateInstanceDiscard(payload)
							return
						}
						yield* engine.CreateInstance(payload)
						yield* engine.InstallProjectWithDependencies({
							instanceId,
							projectId: project.projectId,
							versionId: project.versionId,
							contentType: contentTypeOf(project.projectType),
						})
					}).pipe(Effect.mapError(failed))
				},
		),
	)
}

/** Asks for an `.mrpack` and installs it as a new instance. Answers false when none was picked. */
class CreateFromFile extends Command.Service<CreateFromFile>()('playing/CreateFromFile', {
	success: Schema.Boolean,
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const dialog = yield* Dialog.Dialog
			return () =>
				Effect.gen(function* () {
					const path = yield* dialog.openFile({
						filters: [{ name: 'Modrinth modpack', extensions: ['mrpack'] }],
					})
					if (path === undefined) return false
					yield* engine
						.CreateModpackInstanceDiscard({
							instanceId: newInstanceId(),
							location: { _tag: 'FromFile', path },
							link: null,
						})
						.pipe(Effect.mapError(failed))
					return true
				})
		}),
	)
}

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

/** One instance folder ticked in the import stage. */
const Ticked = Schema.Struct({
	basePath: Schema.String,
	launcherType: ImportLauncherType,
	folder: Schema.String,
})
type Ticked = typeof Ticked.Type

class ImportInstances extends Command.Service<ImportInstances>()('playing/ImportInstances', {
	args: { picked: Schema.Array(Ticked) },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ picked }) =>
					Effect.forEach(
						picked,
						({ launcherType, basePath, folder }) =>
							engine.ImportInstanceDiscard({
								instanceId: newInstanceId(),
								launcherType,
								basePath,
								instanceFolder: folder,
							}),
						{ discard: true },
					).pipe(Effect.mapError(failed)),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	WentTo: { tab: NewInstanceTab },
	ChangedProjectOpen: { open: Schema.Boolean },
	TypedProject: { text: Schema.String },
	SettledProject: { text: Schema.String },
	PickedProject: { id: Schema.String },
	FoundDuplicate: { found: AlreadyInstalled },
	ClickedDuplicate: {},
	ClosedDuplicate: {},
	ClickedBrowse: {},
	ChangedName: { name: Schema.String },
	PickedLoader: { loader: ModLoader },
	PickedGameVersion: { gameVersion: Schema.String },
	ToggledSnapshots: {},
	PickedLoaderVersionType: { type: LoaderVersionType },
	PickedLoaderVersion: { id: Schema.String },
	ClickedUploadIcon: {},
	ClickedRandomizeIcon: {},
	ClickedRemoveIcon: {},
	ToggledIconEditor: { open: Schema.Boolean },
	SavedIcon: { config: IconConfig, symbolAsset: Schema.String },
	GotIcon: { icon: Schema.NullOr(ChosenIcon) },
	ClickedCreate: {},
	ClickedPickFile: {},
	PickedNoFile: {},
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
	Started: { name: Schema.String },
	Failed: { reason: Schema.String },
	RequestedHide: {},
	Ignored: {},
})

const NewInstanceModalEvents = UiSchema.TaggedEnum({ Closed: {} })

const Model = Schema.Struct({
	tab: NewInstanceTab,
	projectOpen: Schema.Boolean,
	projectText: Schema.String,
	projectQuery: Schema.String,
	duplicating: Schema.NullOr(AlreadyInstalled),
	/** The project the search picked, which this instance starts from. */
	project: Schema.NullOr(PickedProject),
	name: Schema.String,
	loader: ModLoader,
	/** Null picks the newest offered. */
	gameVersion: Schema.NullOr(Schema.String),
	snapshots: Schema.Boolean,
	loaderVersionType: LoaderVersionType,
	/** Null picks the newest, for "Other". */
	loaderVersionId: Schema.NullOr(Schema.String),
	icon: Schema.NullOr(ChosenIcon),
	iconEditor: Schema.Boolean,
	importSearch: Schema.String,
	collapsed: Schema.Array(Schema.String),
	importing: Schema.Array(Ticked),
	customPaths: Schema.Array(Schema.String),
	addingPath: Schema.Boolean,
	newPath: Schema.String,
})
type Model = typeof Model.Type

const fresh = (tab: NewInstanceTab): Model => ({
	tab,
	projectOpen: false,
	projectText: '',
	projectQuery: '',
	duplicating: null,
	project: null,
	name: '',
	loader: 'fabric',
	gameVersion: null,
	snapshots: false,
	loaderVersionType: 'stable',
	loaderVersionId: null,
	icon: null,
	iconEditor: false,
	importSearch: '',
	collapsed: [],
	importing: [],
	customPaths: [],
	addingPath: false,
	newPath: '',
})

const sameTick = (a: Ticked, b: Ticked) => a.basePath === b.basePath && a.folder === b.folder

/** The loaders a project can run on; with none named, any. */
const loadersFor = (project: PickedProject | null) =>
	project === null || project.loaders.length === 0
		? newInstanceLoaders
		: newInstanceLoaders.filter((loader) => project.loaders.includes(loader))

type VersionQueries = Pick<Queries, 'gameVersions' | 'loaderGameVersions'>

type Queries = {
	readonly gameVersions: AsyncResult.AsyncResult<
		ReadonlyArray<{ readonly version: string; readonly versionType: string }>
	>
	readonly loaderGameVersions: AsyncResult.AsyncResult<ReadonlyArray<string>>
	readonly loaderVersions: AsyncResult.AsyncResult<
		ReadonlyArray<{ readonly id: string; readonly stable: boolean }>
	>
	readonly instances: AsyncResult.AsyncResult<ReadonlyArray<{ readonly name: string }>>
}

/** The game versions on offer, newest first. `undefined` while they load. */
const offered = (model: Model, queries: VersionQueries) => {
	if (!AsyncResult.isSuccess(queries.gameVersions)) return undefined
	const forLoader =
		model.loader === 'vanilla'
			? 'any'
			: AsyncResult.isSuccess(queries.loaderGameVersions)
				? new Set(queries.loaderGameVersions.value)
				: undefined
	const versions = offeredGameVersions(queries.gameVersions.value, forLoader, model.snapshots)
	const { project } = model
	return project === null || project.gameVersions.length === 0
		? versions
		: versions?.filter((version) => project.gameVersions.includes(version))
}

const pickedVersion = (model: Model, queries: VersionQueries) => {
	const versions = offered(model, queries)
	if (versions === undefined) return undefined
	return model.gameVersion !== null && versions.includes(model.gameVersion)
		? model.gameVersion
		: versions[0]
}

/** "Fabric 1.21.1", with a number after it when an instance already has that name. */
const autoName = (model: Model, queries: Queries) => {
	const version = pickedVersion(model, queries)
	if (version === undefined) return ''
	const base = `${formatLoaderLabel(model.loader)} ${version}`
	const taken = new Set(
		AsyncResult.isSuccess(queries.instances)
			? queries.instances.value.map((each) => each.name)
			: [],
	)
	if (!taken.has(base)) return base
	let counter = 1
	while (taken.has(`${base} (${counter})`)) counter++
	return `${base} (${counter})`
}

const loaderVersionsOf = (queries: Queries) =>
	AsyncResult.isSuccess(queries.loaderVersions) ? queries.loaderVersions.value : []

/** The loader version type in effect: "Stable" gives way to "Latest" when none is stable. */
const effectiveType = (model: Model, queries: Queries) =>
	model.loaderVersionType === 'stable' && !loaderVersionsOf(queries).some((each) => each.stable)
		? 'latest'
		: model.loaderVersionType

/** What `CreateInstance` takes as the loader version. */
const loaderVersionArg = (model: Model, queries: Queries) => {
	if (model.loader === 'vanilla') return null
	const type = effectiveType(model, queries)
	if (type !== 'other') return type
	const versions = loaderVersionsOf(queries)
	return (
		versions.find((each) => each.id === model.loaderVersionId)?.id ?? versions[0]?.id ?? 'latest'
	)
}

/**
 * The old creation flow for an instance: choose how to start (search a project, a custom loader and
 * game version, an `.mrpack`, or another launcher's instances), then set it up. Each way installs in
 * the background, as a workflow the downloads show, so the modal closes as it starts.
 */
const NewInstanceModalNoDeps = Html.component({
	name: 'NewInstanceModal',
	props: Schema.Struct({ open: Schema.Boolean, tab: NewInstanceTab }),
	model: Model,
	message: Message,
	events: NewInstanceModalEvents,
	reads: { intl: I18n },
	queries: {
		gameVersions: { query: GameVersions, args: () => ({}) },
		loaderGameVersions: {
			query: LoaderGameVersions,
			args: ({ model }) => (model.loader === 'vanilla' ? undefined : { loader: model.loader }),
		},
		loaderVersions: {
			query: LoaderVersions,
			args: ({ model, queries }) => {
				const gameVersion = pickedVersion(model, queries)
				return model.loader === 'vanilla' || gameVersion === undefined
					? undefined
					: { loader: model.loader, gameVersion }
			},
		},
		instances: { query: LocalInstances, args: () => ({}) },
		matches: {
			queryMany: SearchProjects,
			args: ({ model }) =>
				!model.projectOpen
					? []
					: [
							{
								query: model.projectQuery,
								index: 'relevance' as const,
								offset: 0,
								limit: 10,
								filters: [
									anyOf('project_types', ['mod', 'modpack', 'resourcepack', 'shader', 'datapack']),
								],
							},
						],
		},
		detected: {
			query: DetectedLaunchers,
			args: ({ model }) =>
				model.tab === 'import-instance' ? { custom: model.customPaths } : undefined,
		},
		recentIcons: { query: RecentIcons, args: () => ({}) },
	},
}).make({
	init: ({ props }) => fresh(props.tab),
	update: {
		// The old stage drew a random icon each time it opened.
		WentTo: ($, { tab }) =>
			tab === 'custom-setup'
				? $.evolve({ tab }).run(
						RandomizeIcon.make({ current: $.model.icon?.config ?? null }).pipe(
							Command.match({
								onSuccess: (icon) => Message.GotIcon({ icon }),
								onFailure: (error) => Message.Failed({ reason: error.reason }),
							}),
						),
					)
				: $.evolve({ tab }),
		ChangedProjectOpen: ($, { open }) => $.evolve({ projectOpen: open }),
		TypedProject: ($, { text }) =>
			text === ''
				? $.evolve({ projectText: '', projectQuery: '' })
				: $.evolve({ projectText: text }).run(
						ProjectSearchDebounce.make({ text }).pipe(
							Command.map(() => Message.SettledProject({ text })),
						),
					),
		SettledProject: ($, { text }) =>
			text === $.model.projectText ? $.evolve({ projectQuery: text }) : $.model,
		PickedProject: ($, { id }) => {
			const result = $.queries.matches[0]?.result
			const hit =
				result !== undefined && AsyncResult.isSuccess(result)
					? result.value.hits.find((each) => each.projectId === id)
					: undefined
			if (hit === undefined || hit.versionId === undefined) return $.model
			const iconUrl = hit.iconUrl ?? null
			const projectType = hit.projectTypes[0] ?? 'mod'
			const cleared = $.evolve({ projectOpen: false, projectText: '', projectQuery: '' })
			if (projectType === 'modpack')
				return cleared.run(
					InstallModpack.make({
						projectId: hit.projectId,
						versionId: hit.versionId,
						title: hit.title,
						iconUrl,
						duplicate: false,
					}).pipe(
						Command.map((outcome) =>
							outcome._tag === 'Installed'
								? Message.Started({ name: hit.title })
								: outcome._tag === 'InstallFailed'
									? Message.Failed({ reason: outcome.reason })
									: Message.FoundDuplicate({ found: outcome }),
						),
					),
				)
			const project: PickedProject = {
				projectId: hit.projectId,
				versionId: hit.versionId,
				title: hit.title,
				iconUrl,
				projectType,
				loaders: ModLoader.literals.filter((loader) => loadersOf(hit.loaders).includes(loader)),
				gameVersions: hit.projectLoaderFields?.gameVersions ?? [],
			}
			return cleared
				.evolve({
					tab: 'custom-setup',
					project,
					name: hit.title,
					loader: loadersFor(project)[0] ?? 'vanilla',
					gameVersion: null,
				})
				.run(
					RandomizeIcon.make({ current: null }).pipe(
						Command.match({
							onSuccess: (icon) => Message.GotIcon({ icon }),
							onFailure: (error) => Message.Failed({ reason: error.reason }),
						}),
					),
				)
		},
		FoundDuplicate: ($, { found }) => $.evolve({ duplicating: found }),
		ClickedDuplicate: ($) => {
			const found = $.model.duplicating
			if (found === null) return $.model
			return $.run(
				InstallModpack.make({
					projectId: found.projectId,
					versionId: found.versionId,
					title: found.title,
					iconUrl: found.iconUrl,
					duplicate: true,
				}).pipe(
					Command.map((outcome) =>
						outcome._tag === 'InstallFailed'
							? Message.Failed({ reason: outcome.reason })
							: Message.Started({ name: found.title }),
					),
				),
			)
		},
		ClosedDuplicate: ($) => $.evolve({ duplicating: null }),
		ClickedBrowse: ($) => $.run(GoToBrowse.make().pipe(Command.map(() => Message.RequestedHide()))),
		ChangedName: ($, { name }) => $.evolve({ name }),
		PickedLoader: ($, { loader }) => $.evolve({ loader, gameVersion: null, loaderVersionId: null }),
		PickedGameVersion: ($, { gameVersion }) => $.evolve({ gameVersion, loaderVersionId: null }),
		ToggledSnapshots: ($) => $.evolve({ snapshots: !$.model.snapshots }),
		PickedLoaderVersionType: ($, { type }) => $.evolve({ loaderVersionType: type }),
		PickedLoaderVersion: ($, { id }) => $.evolve({ loaderVersionId: id }),
		ClickedUploadIcon: ($) =>
			$.run(PickIcon.make().pipe(Command.map((icon) => Message.GotIcon({ icon })))),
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
			const gameVersion = pickedVersion($.model, $.queries)
			if (gameVersion === undefined) return $.model
			const name = $.model.name.trim() || autoName($.model, $.queries)
			return $.run(
				CreateInstance.make({
					name,
					gameVersion,
					loader: $.model.loader,
					loaderVersion: loaderVersionArg($.model, $.queries),
					icon: $.model.icon,
					project: $.model.project,
				}).pipe(
					Command.match({
						onSuccess: () => Message.Ignored(),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			)
				.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.started, { name }),
							type: 'success',
							autoCloseMs: 4000,
						},
					}),
				)
				.emit(NewInstanceModalEvents.Closed())
		},
		Ignored: ($) => $.model,
		ClickedPickFile: ($) =>
			$.run(
				CreateFromFile.make().pipe(
					Command.match({
						onSuccess: (picked) => (picked ? Message.RequestedHide() : Message.PickedNoFile()),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			),
		PickedNoFile: ($) => $.model,
		ClickedBrowseLauncher: ($) =>
			$.run(PickFolder.make().pipe(Command.map((path) => Message.PickedFolder({ path })))),
		PickedFolder: ($, { path }) => (path === null ? $.model : $.evolve({ newPath: path })),
		TypedLauncherPath: ($, { text }) => $.evolve({ newPath: text }),
		ShowedAddPath: ($) => $.evolve({ addingPath: true }),
		ClickedAddLauncherPath: ($) => {
			const path = $.model.newPath.trim()
			return path === '' || $.model.customPaths.includes(path)
				? $.model
				: $.evolve({ customPaths: [...$.model.customPaths, path], newPath: '', addingPath: false })
		},
		SearchedImport: ($, { text }) => $.evolve({ importSearch: text }),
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
			const result = $.queries.detected
			const source = AsyncResult.isSuccess(result)
				? result.value.find((each) => each.basePath === basePath)
				: undefined
			if (source === undefined) return $.model
			const others = $.model.importing.filter((each) => each.basePath !== basePath)
			return $.evolve({
				importing: on
					? [
							...others,
							...source.instances.map((folder) => ({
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
				: $.run(
						ImportInstances.make({ picked: $.model.importing }).pipe(
							Command.match({
								onSuccess: () => Message.RequestedHide(),
								onFailure: (error) => Message.Failed({ reason: error.reason }),
							}),
						),
					),
		Started: ($, { name }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.started, { name }),
						type: 'success',
						autoCloseMs: 4000,
					},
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

		const typeBody = () => {
			const match = h.queries.matches[0]?.result
			const results =
				match !== undefined && AsyncResult.isSuccess(match)
					? match.value.hits.map((hit) => ({
							id: hit.projectId,
							title: hit.title,
							iconUrl: hit.iconUrl,
						}))
					: undefined
			return h.div.class('flex flex-col gap-4').children(
				label(intl.formatMessage(messages.knownProject)),
				ProjectCombobox(h, {
					key: 'project',
					open: model.projectOpen,
					value: model.projectText,
					results,
					placeholder: intl.formatMessage(messages.searchProject),
					loadingLabel: intl.formatMessage(commonMessages.loadingLabel),
					noResultsLabel: intl.formatMessage(messages.noResults),
					onInput: (text) => Message.TypedProject({ text }),
					onOpenChange: (open) => Message.ChangedProjectOpen({ open }),
					onPick: (id) => Message.PickedProject({ id }),
				}),
				h.div
					.class('flex items-center gap-3')
					.children(
						h.div.class('h-px w-full flex-1 bg-surface-5'),
						h.span
							.class('text-sm text-secondary')
							.children(intl.formatMessage(commonMessages.orLabel)),
						h.div.class('h-px w-full flex-1 bg-surface-5'),
					),
				label(intl.formatMessage(messages.typeTitle)),
				h.div.class('flex flex-col gap-3').children(
					BigOptionButton(h, {
						icon: BoxesIcon,
						title: intl.formatMessage(messages.customTitle),
						description: intl.formatMessage(messages.customDescription),
					}).on('click', Message.WentTo({ tab: 'custom-setup' })),
					BigOptionButton(h, {
						icon: CompassIcon,
						title: intl.formatMessage(messages.modpackBaseTitle),
						description: intl.formatMessage(messages.modpackBaseDescription),
					}).on('click', Message.ClickedBrowse()),
					BigOptionButton(h, {
						icon: UploadIcon,
						title: intl.formatMessage(messages.uploadTitle),
						description: intl.formatMessage(messages.uploadDescription),
						disabled: h.isRunning(CreateFromFile),
					}).on('click', Message.ClickedPickFile()),
					BigOptionButton(h, {
						icon: BoxImportIcon,
						title: intl.formatMessage(messages.importTitle),
						description: intl.formatMessage(messages.importDescription),
					}).on('click', Message.WentTo({ tab: 'import-instance' })),
				),
			)
		}

		const customBody = () => {
			const versions = offered(model, h.queries)
			const version = pickedVersion(model, h.queries)
			const { project, icon } = model
			const loaderVersions = loaderVersionsOf(h.queries)
			const type = effectiveType(model, h.queries)
			return h.div.class('flex flex-col gap-6').children(
				project !== null &&
					h.div.class('flex items-center gap-2.5 rounded-xl bg-surface-2 p-3').children(
						h.div
							.class(
								'size-14 shrink-0 overflow-hidden rounded-2xl border border-solid border-surface-5',
							)
							.children(
								project.iconUrl !== null &&
									Avatar(h, {
										props: {
											src: project.iconUrl,
											alt: project.title,
											size: '100%',
											noShadow: true,
										},
									}),
							),
						label(project.title),
					),
				h.div.class('flex items-center gap-2.5').children(
					h.div.class('group relative size-[7.75rem] shrink-0').children(
						InstanceIcon(h, {
							props: {
								instanceId: 'new-instance',
								name: '',
								iconPath: icon?.path ?? null,
								size: '100%',
							},
						}),
						icon !== null &&
							h.div
								.class(
									'pointer-events-none absolute right-1.5 top-1.5 opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100',
								)
								.children(
									Button(h, { size: 'sm' })
										.class('!p-2')
										.attr('aria-label', intl.formatMessage(commonMessages.removeImageButton))
										.on('click', Message.ClickedRemoveIcon())
										.children(XIcon(h)),
								),
					),
					h.div.class('flex flex-col gap-1.5').children(
						Button(h, { type: 'outlined' })
							.on('click', Message.ClickedUploadIcon())
							.children(UploadIcon(h), intl.formatMessage(messages.uploadIcon)),
						Button(h, { type: 'outlined', disabled: h.isRunning(RandomizeIcon) })
							.on('click', Message.ClickedRandomizeIcon())
							.children(RefreshCwIcon(h), intl.formatMessage(messages.randomizeIcon)),
						Button(h, { type: 'outlined' })
							.on('click', Message.ToggledIconEditor({ open: true }))
							.children(PaletteIcon(h), intl.formatMessage(messages.customizeIcon)),
					),
				),
				h.div.class('flex flex-col gap-2').children(
					label(intl.formatMessage(messages.nameLabel)),
					Input(h, {
						key: 'name',
						value: model.name,
						placeholder: autoName(model, h.queries) || intl.formatMessage(messages.namePlaceholder),
						onInput: (value) => Message.ChangedName({ name: String(value ?? '') }),
					}),
				),
				h.div.class('flex flex-col gap-2').children(
					label(intl.formatMessage(messages.loaderLabel)),
					Chips(h, {
						items: loadersFor(project),
						selected: model.loader,
						capitalize: false,
						neverEmpty: false,
						formatLabel: formatLoaderLabel,
						onInput: (loader) => Message.PickedLoader({ loader: loader ?? model.loader }),
					}),
				),
				h.div.class('flex flex-col gap-2').children(
					label(intl.formatMessage(commonMessages.gameVersionLabel)),
					AsyncResult.isFailure(h.queries.gameVersions) ||
						AsyncResult.isFailure(h.queries.loaderGameVersions)
						? h.p.class('m-0 text-red').children(intl.formatMessage(messages.versionsFailed))
						: SearchableCombobox(h, {
								key: 'game-version',
								props: {
									options: (versions ?? []).map((id) => ({ value: id, label: id })),
									value: version ?? null,
									placeholder: intl.formatMessage(messages.selectGameVersion),
									searchPlaceholder: intl.formatMessage(messages.searchGameVersion),
									emptyLabel:
										versions === undefined
											? intl.formatMessage(commonMessages.loadingLabel)
											: intl.formatMessage(messages.noVersions),
									footer: {
										label: intl.formatMessage(
											model.snapshots
												? commonMessages.hideSnapshotsButton
												: commonMessages.showAllVersionsButton,
										),
										on: model.snapshots,
									},
								},
								onEmit: {
									Selected: ({ value }) => Message.PickedGameVersion({ gameVersion: value }),
									FooterClicked: () => Message.ToggledSnapshots(),
								},
							}),
				),
				model.loader !== 'vanilla' &&
					Collapsible(h, {
						key: 'loader-version',
						props: { collapsed: version === undefined, overflowVisible: true },
						slots: {
							body: h.div.class('flex flex-col gap-2').children(
								label(intl.formatMessage(messages.loaderVersionLabel)),
								Chips(h, {
									items: LoaderVersionType.literals,
									selected: type,
									capitalize: false,
									formatLabel: (each) => intl.formatMessage(messages[each]),
									disabledItems: loaderVersions.some((each) => each.stable) ? [] : NO_STABLE,
									disabledTooltip: intl.formatMessage(messages.noStable),
									onInput: (picked) =>
										Message.PickedLoaderVersionType({ type: picked ?? 'latest' }),
								}),
								type === 'other' &&
									SearchableCombobox(h, {
										key: 'loader-version-id',
										props: {
											options: loaderVersions.map((each) => ({ value: each.id, label: each.id })),
											value:
												loaderVersions.find((each) => each.id === model.loaderVersionId)?.id ??
												loaderVersions[0]?.id ??
												null,
											placeholder: intl.formatMessage(messages.selectLoaderVersion),
											searchPlaceholder: intl.formatMessage(messages.searchLoaderVersion),
											emptyLabel: AsyncResult.isSuccess(h.queries.loaderVersions)
												? intl.formatMessage(messages.noVersions)
												: intl.formatMessage(commonMessages.loadingLabel),
										},
										onEmit: {
											Selected: ({ value }) => Message.PickedLoaderVersion({ id: value }),
											FooterClicked: () => Message.Ignored(),
										},
									}),
							),
						},
					}),
			)
		}

		const importBody = () => {
			const detected = h.queries.detected
			const query = model.importSearch.trim().toLowerCase()
			const sources = AsyncResult.isSuccess(detected) ? detected.value : []
			const shownOf = (source: (typeof sources)[number]) =>
				query === ''
					? source.instances
					: source.instances.filter((name) => name.toLowerCase().includes(query))
			const visible = sources.filter((source) => shownOf(source).length > 0)
			const isTicked = (source: (typeof sources)[number], folder: string) =>
				model.importing.some((each) => each.basePath === source.basePath && each.folder === folder)
			return h.div.class('flex flex-col gap-2').children(
				h.div.class('flex items-center justify-between').children(
					label(intl.formatMessage(messages.launcherInstances)),
					Button(h, { type: 'quiet', size: 'xs' })
						.class('!h-6', model.importing.length === 0 && 'invisible')
						.on('click', Message.ClearedImport())
						.children(intl.formatMessage(messages.clearAll)),
				),
				!AsyncResult.isSuccess(detected)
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
										const count = source.instances.filter((folder) =>
											isTicked(source, folder),
										).length
										const open = !model.collapsed.includes(source.basePath)
										return h.div
											.key(source.basePath)
											.class(
												'flex flex-col overflow-clip rounded-xl border border-solid border-surface-4 shadow-sm',
											)
											.children(
												h.div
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
															value: count === source.instances.length,
															indeterminate: count > 0 && count < source.instances.length,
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
															shownOf(source).map((folder, index) =>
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
				header:
					model.tab === 'import-instance'
						? intl.formatMessage(messages.importHeader)
						: intl.formatMessage(messages.header),
				width: '560px',
				scrollable: true,
				maxContentHeight: '72vh',
				hasActions: model.tab !== 'setup-type',
			},
			onEmit: { Hide: () => Message.RequestedHide(), AfterHide: () => undefined },
			slots: {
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
					ModpackAlreadyInstalledModal(h, {
						key: 'duplicate',
						props: { found: model.duplicating },
						onEmit: {
							Duplicate: () => Message.ClickedDuplicate(),
							Closed: () => Message.ClosedDuplicate(),
						},
					}),
				),
				actions: h.div.class('flex items-center justify-between gap-2').children(
					Button(h, { type: 'outlined' })
						.on('click', Message.WentTo({ tab: 'setup-type' }))
						.children(LeftArrowIcon(h), intl.formatMessage(commonMessages.backButton)),
					model.tab === 'custom-setup'
						? Button(h, {
								type: 'colored',
								color: 'brand',
								disabled:
									pickedVersion(model, h.queries) === undefined || h.isRunning(CreateInstance),
							})
								.on('click', Message.ClickedCreate())
								.children(PlusIcon(h), intl.formatMessage(messages.create))
						: Button(h, {
								type: 'colored',
								color: 'brand',
								disabled: model.importing.length === 0 || h.isRunning(ImportInstances),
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
			SearchProjects.layer,
			DetectedLaunchers.layer,
			RecentIcons.layer,
			ProjectSearchDebounce.layer,
			InstallModpack.layer,
			RandomizeIcon.layer,
			DrawIcon.layer,
			PickIcon.layer,
			CreateInstance.layer,
			CreateFromFile.layer,
			PickFolder.layer,
			GoToBrowse.layer,
			ImportInstances.layer,
		),
	),
)
