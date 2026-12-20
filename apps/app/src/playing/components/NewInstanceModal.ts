import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { ImportLauncherType, ModLoader } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { BigOptionButton } from '@amberite/ui/components/base/BigOptionButton'
import { Chips } from '@amberite/ui/components/base/Chips'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoaderLabel } from '@amberite/ui/utils/loaders'
import BoxesIcon from '@modrinth/assets/icons/boxes.svg?view'
import BoxImportIcon from '@modrinth/assets/icons/box-import.svg?view'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import FolderOpenIcon from '@modrinth/assets/icons/folder-open.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import { Dialog } from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, Query, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { Picker } from '../../components/Picker.ts'
import { ActionFailed, newInstanceId } from '../commands.ts'
import { defaultInstanceName, newInstanceLoaders, offeredGameVersions } from '../newInstance.ts'
import { GameVersions, LoaderGameVersions } from '../versions.ts'

const messages = defineMessages({
	header: { id: 'creation-flow.title.create-instance', defaultMessage: 'Create instance' },
	importHeader: { id: 'creation-flow.title.import-instance', defaultMessage: 'Import instance' },
	or: { id: 'label.or', defaultMessage: 'or' },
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
	name: { id: 'app.new-instance.name', defaultMessage: 'Name' },
	loader: { id: 'app.new-instance.loader', defaultMessage: 'Loader' },
	gameVersion: { id: 'app.new-instance.game-version', defaultMessage: 'Game version' },
	snapshots: { id: 'app.new-instance.show-snapshots', defaultMessage: 'Show snapshots' },
	loadingVersions: {
		id: 'app.new-instance.loading-versions',
		defaultMessage: 'Loading versions...',
	},
	versionsFailed: {
		id: 'app.new-instance.versions-failed',
		defaultMessage: 'Could not load the game versions. Check your connection.',
	},
	create: { id: 'creation-flow.button.create-instance', defaultMessage: 'Create instance' },
	launcherFolder: { id: 'app.new-instance.launcher-folder', defaultMessage: 'Launcher folder' },
	browse: { id: 'app.new-instance.browse', defaultMessage: 'Browse' },
	noLauncherFolder: {
		id: 'app.new-instance.no-launcher-folder',
		defaultMessage: 'No folder found for this launcher. Browse to pick it.',
	},
	noImportable: {
		id: 'app.new-instance.no-importable',
		defaultMessage: 'No instances found in this folder.',
	},
	importCount: {
		id: 'creation-flow.button.import-instances',
		defaultMessage: 'Import {count, plural, one {# instance} other {# instances}}',
	},
	started: { id: 'app.new-instance.started', defaultMessage: 'Installing {name}' },
	couldNotCreate: {
		id: 'app.new-instance.failed',
		defaultMessage: 'Could not create the instance',
	},
})

export const NewInstanceTab = Schema.Literals(['setup-type', 'import-instance', 'custom-setup'])
export type NewInstanceTab = typeof NewInstanceTab.Type

const launchers = ImportLauncherType.literals.filter((launcher) => launcher !== 'Unknown')

class DefaultLauncherPath extends Query.Service<DefaultLauncherPath>()(
	'playing/DefaultLauncherPath',
	{
		args: { launcherType: ImportLauncherType },
		success: Schema.NullOr(Schema.String),
		staleTime: 'Infinity',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => (args) => desktop.GetDefaultLauncherPath(args).pipe(Effect.orDie),
		),
	)
}

class ImportableInstances extends Query.Service<ImportableInstances>()(
	'playing/ImportableInstances',
	{
		args: { launcherType: ImportLauncherType, basePath: Schema.String },
		success: Schema.Array(Schema.String),
		error: ActionFailed,
		staleTime: 'Infinity',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => (args) =>
				desktop.ListImportableInstances(args).pipe(
					Effect.catchTags({
						LauncherFolderUnreadable: (error) =>
							Effect.fail(new ActionFailed({ reason: error.reason })),
					}),
					Effect.orDie,
				),
		),
	)
}

const failed = (error: { readonly message: string }) => new ActionFailed({ reason: error.message })

class CreateInstance extends Command.Service<CreateInstance>()('playing/CreateInstance', {
	args: { name: Schema.String, gameVersion: Schema.String, loader: ModLoader },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ name, gameVersion, loader }) =>
					engine
						.CreateInstanceDiscard({
							instanceId: newInstanceId(),
							name,
							gameVersion,
							loader,
							loaderVersion: loader === 'vanilla' ? null : 'stable',
							iconPath: null,
							iconConfig: null,
							link: null,
						})
						.pipe(Effect.asVoid, Effect.mapError(failed)),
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

class ImportInstances extends Command.Service<ImportInstances>()('playing/ImportInstances', {
	args: {
		launcherType: ImportLauncherType,
		basePath: Schema.String,
		folders: Schema.Array(Schema.String),
	},
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ launcherType, basePath, folders }) =>
					Effect.forEach(
						folders,
						(instanceFolder) =>
							engine.ImportInstanceDiscard({
								instanceId: newInstanceId(),
								launcherType,
								basePath,
								instanceFolder,
							}),
						{ discard: true },
					).pipe(Effect.mapError(failed)),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	WentTo: { tab: NewInstanceTab },
	ChangedName: { name: Schema.String },
	PickedLoader: { loader: ModLoader },
	PickedGameVersion: { gameVersion: Schema.String },
	ToggledSnapshots: { snapshots: Schema.Boolean },
	ClickedCreate: {},
	ClickedPickFile: {},
	PickedLauncher: { launcherType: ImportLauncherType },
	ClickedBrowse: {},
	PickedFolder: { path: Schema.NullOr(Schema.String) },
	ToggledImport: { folder: Schema.String },
	ClickedImport: {},
	Started: { name: Schema.String },
	PickedNoFile: {},
	Failed: { reason: Schema.String },
	RequestedHide: {},
})

const NewInstanceModalEvents = UiSchema.TaggedEnum({ Closed: {} })

const Model = Schema.Struct({
	tab: NewInstanceTab,
	name: Schema.String,
	loader: ModLoader,
	/** Null picks the newest offered. */
	gameVersion: Schema.NullOr(Schema.String),
	snapshots: Schema.Boolean,
	launcherType: ImportLauncherType,
	/** Null uses the launcher's default folder. */
	launcherPath: Schema.NullOr(Schema.String),
	importing: Schema.Array(Schema.String),
})

const fresh = (tab: NewInstanceTab): Model => ({
	tab,
	name: '',
	loader: 'vanilla',
	gameVersion: null,
	snapshots: false,
	launcherType: 'PrismLauncher',
	launcherPath: null,
	importing: [],
})

/**
 * Makes an instance: a custom one from a loader and game version, one from an `.mrpack`, or copies
 * of another launcher's instances. Each installs in the background, as a workflow the downloads
 * show, so the modal closes as soon as it starts.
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
		loaderVersions: {
			query: LoaderGameVersions,
			args: ({ model }) => (model.loader === 'vanilla' ? undefined : { loader: model.loader }),
		},
		defaultPath: {
			query: DefaultLauncherPath,
			args: ({ model }) =>
				model.tab === 'import-instance' ? { launcherType: model.launcherType } : undefined,
		},
		importable: {
			query: ImportableInstances,
			args: ({ model, queries }) => {
				const basePath = launcherFolder(model, queries.defaultPath)
				return basePath === null ? undefined : { launcherType: model.launcherType, basePath }
			},
		},
	},
}).make({
	init: ({ props }) => fresh(props.tab),
	update: {
		WentTo: ($, { tab }) => $.evolve({ tab }),
		ChangedName: ($, { name }) => $.evolve({ name }),
		PickedLoader: ($, { loader }) => $.evolve({ loader, gameVersion: null }),
		PickedGameVersion: ($, { gameVersion }) => $.evolve({ gameVersion }),
		ToggledSnapshots: ($, { snapshots }) => $.evolve({ snapshots, gameVersion: null }),
		ClickedCreate: ($) => {
			const gameVersion = pickedVersion($.model, $.queries)
			if (gameVersion === undefined) return $.model
			const name = $.model.name.trim() || defaultInstanceName($.model.loader, gameVersion)
			return $.run(
				CreateInstance.make({ name, gameVersion, loader: $.model.loader }).pipe(
					Command.match({
						onSuccess: () => Message.Started({ name }),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			)
		},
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
		PickedLauncher: ($, { launcherType }) =>
			$.evolve({ launcherType, launcherPath: null, importing: [] }),
		ClickedBrowse: ($) =>
			$.run(PickFolder.make().pipe(Command.map((path) => Message.PickedFolder({ path })))),
		PickedFolder: ($, { path }) =>
			path === null ? $.model : $.evolve({ launcherPath: path, importing: [] }),
		ToggledImport: ($, { folder }) =>
			$.evolve({
				importing: $.model.importing.includes(folder)
					? $.model.importing.filter((picked) => picked !== folder)
					: [...$.model.importing, folder],
			}),
		ClickedImport: ($) => {
			const basePath = launcherFolder($.model, $.queries.defaultPath)
			if (basePath === null || $.model.importing.length === 0) return $.model
			return $.run(
				ImportInstances.make({
					launcherType: $.model.launcherType,
					basePath,
					folders: $.model.importing,
				}).pipe(
					Command.match({
						onSuccess: () => Message.RequestedHide(),
						onFailure: (error) => Message.Failed({ reason: error.reason }),
					}),
				),
			)
		},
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
		const customBody = () => {
			const versions = offered(model, h.queries)
			const version = pickedVersion(model, h.queries)
			return h.div.class('flex flex-col gap-4').children(
				field(
					h,
					intl.formatMessage(messages.name),
					Input(h, {
						key: 'name',
						value: model.name,
						placeholder: version === undefined ? '' : defaultInstanceName(model.loader, version),
						onInput: (value) => Message.ChangedName({ name: String(value ?? '') }),
					}),
				),
				field(
					h,
					intl.formatMessage(messages.loader),
					Chips(h, {
						items: newInstanceLoaders,
						selected: model.loader,
						capitalize: false,
						formatLabel: formatLoaderLabel,
						onInput: (loader) => Message.PickedLoader({ loader: loader ?? 'vanilla' }),
					}),
				),
				field(
					h,
					intl.formatMessage(messages.gameVersion),
					AsyncResult.isFailure(h.queries.gameVersions) ||
						AsyncResult.isFailure(h.queries.loaderVersions)
						? h.p.class('m-0 text-red').children(intl.formatMessage(messages.versionsFailed))
						: versions === undefined || version === undefined
							? h.p
									.class('m-0 text-secondary')
									.children(intl.formatMessage(messages.loadingVersions))
							: h.div.class('flex items-center gap-4').children(
									Picker(h, {
										key: 'game-version',
										label: intl.formatMessage(messages.gameVersion),
										value: version,
										options: versions.map((id) => [id, id] as const),
										onPick: (gameVersion) => Message.PickedGameVersion({ gameVersion }),
									}),
									Checkbox(h, {
										key: 'snapshots',
										value: model.snapshots,
										label: intl.formatMessage(messages.snapshots),
										onInput: (snapshots) => Message.ToggledSnapshots({ snapshots }),
									}),
								),
				),
			)
		}

		const launcherBody = () => {
			const folder = launcherFolder(model, h.queries.defaultPath)
			const importable = h.queries.importable
			return h.div.class('flex flex-col gap-4').children(
				Chips(h, {
					items: launchers,
					selected: model.launcherType,
					capitalize: false,
					onInput: (launcherType) =>
						Message.PickedLauncher({ launcherType: launcherType ?? 'PrismLauncher' }),
				}),
				field(
					h,
					intl.formatMessage(messages.launcherFolder),
					h.div
						.class('flex items-center gap-2')
						.children(
							h.code
								.class('min-w-0 flex-1 truncate rounded-lg bg-button-bg px-3 py-2 text-sm')
								.children(folder ?? intl.formatMessage(messages.noLauncherFolder)),
							Button(h, {})
								.on('click', Message.ClickedBrowse())
								.children(FolderOpenIcon(h), intl.formatMessage(messages.browse)),
						),
				),
				folder !== null &&
					(AsyncResult.isFailure(importable)
						? h.p
								.class('m-0 text-red')
								.children(
									AsyncResult.error(importable).pipe((error) =>
										error._tag === 'Some' ? error.value.reason : '',
									),
								)
						: AsyncResult.isSuccess(importable) && importable.value.length === 0
							? h.p.class('m-0 text-secondary').children(intl.formatMessage(messages.noImportable))
							: AsyncResult.isSuccess(importable) &&
								h.div.class('flex max-h-64 flex-col gap-1 overflow-y-auto').children(
									importable.value.map((folderName) =>
										Checkbox(h, {
											key: `import:${folderName}`,
											value: model.importing.includes(folderName),
											label: folderName,
											onInput: () => Message.ToggledImport({ folder: folderName }),
										}),
									),
								)),
			)
		}
		const typeBody = () =>
			h.div.class('flex flex-col gap-4').children(
				h.span
					.class('font-semibold text-contrast')
					.children(intl.formatMessage(messages.typeTitle)),
				h.div.class('flex flex-col gap-3').children(
					BigOptionButton(h, {
						icon: BoxesIcon,
						title: intl.formatMessage(messages.customTitle),
						description: intl.formatMessage(messages.customDescription),
					}).on('click', Message.WentTo({ tab: 'custom-setup' })),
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

		const back = Button(h, { type: 'outlined' })
			.on('click', Message.WentTo({ tab: 'setup-type' }))
			.children(LeftArrowIcon(h), intl.formatMessage(commonMessages.backButton))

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
				body:
					model.tab === 'setup-type'
						? typeBody()
						: model.tab === 'custom-setup'
							? customBody()
							: launcherBody(),
				actions: h.div.class('flex items-center justify-between gap-2').children(
					back,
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
									intl.formatMessage(messages.importCount, { count: model.importing.length }),
								),
				),
			},
		})
	},
})

type Model = typeof Model.Type

type Queries = {
	readonly gameVersions: AsyncResult.AsyncResult<
		ReadonlyArray<{ readonly version: string; readonly versionType: string }>
	>
	readonly loaderVersions: AsyncResult.AsyncResult<ReadonlyArray<string>>
}

const offered = (model: Model, queries: Queries) => {
	if (!AsyncResult.isSuccess(queries.gameVersions)) return undefined
	const loaderVersions =
		model.loader === 'vanilla'
			? 'any'
			: AsyncResult.isSuccess(queries.loaderVersions)
				? new Set(queries.loaderVersions.value)
				: undefined
	return offeredGameVersions(queries.gameVersions.value, loaderVersions, model.snapshots)
}

const pickedVersion = (model: Model, queries: Queries) => {
	const versions = offered(model, queries)
	if (versions === undefined) return undefined
	return model.gameVersion !== null && versions.includes(model.gameVersion)
		? model.gameVersion
		: versions[0]
}

const launcherFolder = (
	model: Model,
	defaultPath: AsyncResult.AsyncResult<string | null>,
): string | null =>
	model.launcherPath ?? (AsyncResult.isSuccess(defaultPath) ? defaultPath.value : null)

const field = <M>(h: Html.H<M>, label: string, ...children: ReadonlyArray<View.Content<M>>) =>
	h.div
		.class('flex flex-col gap-2')
		.children(h.span.class('font-semibold text-contrast').children(label), ...children)

export const NewInstanceModal = NewInstanceModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			GameVersions.layer,
			LoaderGameVersions.layer,
			DefaultLauncherPath.layer,
			ImportableInstances.layer,
			CreateInstance.layer,
			CreateFromFile.layer,
			PickFolder.layer,
			ImportInstances.layer,
		),
	),
)
