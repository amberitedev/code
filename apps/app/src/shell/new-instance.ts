import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { IconConfig, ImportLauncherType, ModLoader } from '@amberite/contracts/engine'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import * as DateTime from 'effect/DateTime'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Router, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
	AlreadyInstalled,
	InstallServerProject,
	ServerInstall,
	ServerInstallOutcome,
	startModpackInstance,
} from '../content/install.ts'
import { causeMessage } from '../causeMessage.ts'
import { newInstanceId } from '../playing/commands.ts'
import { enableSandbox, offersSandbox } from '../playing/sandbox.ts'
import { AppRoute } from '../routes.ts'
import { AddedPopup, Popups } from './popups.ts'

/**
 * The creation flow's stages, as the old instance flow had them: choose how to start, import from
 * another launcher, or pick a loader and game version.
 */
export const NewInstanceTab = Schema.Literals(['setup-type', 'import-instance', 'custom-setup'])
export type NewInstanceTab = typeof NewInstanceTab.Type

/**
 * What a project picked in the search needs, to be installed into the instance made for it.
 * `versionId` null installs the newest that fits.
 */
export const PickedProject = Schema.Struct({
	projectId: Schema.String,
	versionId: Schema.NullOr(Schema.String),
	title: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	/** The organization or user it belongs to. */
	owner: Schema.optionalKey(Schema.String),
	projectType: Schema.String,
	loaders: Schema.Array(ModLoader),
	gameVersions: Schema.Array(Schema.String),
})
export type PickedProject = typeof PickedProject.Type

/** The icon file the new instance gets, and the editor settings when it was generated. */
export const ChosenIcon = Schema.Struct({ path: Schema.String, config: Schema.NullOr(IconConfig) })
export type ChosenIcon = typeof ChosenIcon.Type

/** One instance folder ticked in the import stage. */
export const Ticked = Schema.Struct({
	basePath: Schema.String,
	launcherType: ImportLauncherType,
	folder: Schema.String,
})
export type Ticked = typeof Ticked.Type

const ModpackPack = Schema.Struct({
	projectId: Schema.String,
	versionId: Schema.String,
	title: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
})

/** An `.mrpack` file Modrinth doesn't fully know, waiting for the user to confirm. */
const UnknownPack = Schema.Struct({
	path: Schema.String,
	fileName: Schema.String,
	externalFiles: Schema.Array(Schema.String),
	/** The App's sandbox is off, so the warning offers to install with it on. */
	offerSandbox: Schema.Boolean,
})

/** How the user answered the warning about an unknown `.mrpack` file. */
const Confirmed = Schema.Struct({ sandbox: Schema.Boolean, dontShowAgain: Schema.Boolean })

/** What the dialog asks the shell to make. The shell keeps going after the dialog closes. */
export const NewInstanceRequest = Schema.TaggedUnion({
	Custom: {
		name: Schema.String,
		gameVersion: Schema.String,
		loader: ModLoader,
		loaderVersion: Schema.NullOr(Schema.String),
		icon: Schema.NullOr(ChosenIcon),
		/** Installed into the instance once it is ready. */
		project: Schema.NullOr(PickedProject),
	},
	/** A modpack, unless this machine has the pack already. Without a version, its newest. */
	Modpack: { projectId: Schema.String, versionId: Schema.optionalKey(Schema.String) },
	DuplicateModpack: { pack: ModpackPack },
	/** `confirmed` null reads the file first, and asks when Modrinth doesn't fully know it. */
	ModpackFile: { path: Schema.String, confirmed: Schema.NullOr(Confirmed) },
	Import: { picked: Schema.Array(Ticked) },
})
export type NewInstanceRequest = typeof NewInstanceRequest.Type

/** What making an instance came to: where to go, a pack to confirm, or why not. */
const Made = Schema.TaggedUnion({
	Opened: { instanceId: Schema.String },
	Stayed: {},
	Found: { found: AlreadyInstalled },
	Unknown: { pack: UnknownPack },
	Failed: { reason: Schema.String },
})
type Made = typeof Made.Type

const opened = (instanceId: string): Made => ({ _tag: 'Opened', instanceId })
const stayed: Made = { _tag: 'Stayed' }
const found = (pack: typeof AlreadyInstalled.Type): Made => ({ _tag: 'Found', found: pack })
const failed = (reason: string): Made => ({ _tag: 'Failed', reason })

const contentTypeOf = (projectType: string) =>
	(['mod', 'plugin', 'datapack', 'resourcepack', 'shader'] as const).find(
		(type) => type === projectType,
	) ?? 'mod'

const findUnknownPack = Effect.fn('NewInstance.findUnknownPack')(function* (
	engine: Engine['Service'],
	desktop: Desktop['Service'],
	path: string,
) {
	const { unknownFile, externalFiles } = yield* engine.PreviewModpackFile({ path })
	const settings = yield* desktop.GetClientSettings()
	if (!settings.warnOnUnknownModpacks || (!unknownFile && externalFiles.length === 0)) return null
	return {
		path,
		fileName: path.split(/[\\/]/).at(-1) ?? path,
		externalFiles,
		offerSandbox: yield* offersSandbox(desktop),
	}
})

/** The project's newest version for the instance, or its newest of all when none fits. */
const versionFor = Effect.fn('NewInstance.versionFor')(function* (
	modrinth: Modrinth['Service'],
	{ projectId, versionId }: PickedProject,
	{ gameVersion, loader }: { readonly gameVersion: string; readonly loader: ModLoader },
) {
	if (versionId !== null) return versionId
	const versions = (yield* modrinth.api.projects.getProjectVersions({
		params: { id: projectId },
		query: {},
	})).toSorted((a, b) => DateTime.Order(b.datePublished, a.datePublished))
	const loaders = loader === 'vanilla' ? ['vanilla', 'datapack', 'minecraft'] : [loader]
	const fits = versions.find(
		(version) =>
			version.gameVersions.includes(gameVersion) &&
			loaders.some((each) => version.loaders.includes(each)),
	)
	return (fits ?? versions[0])?.id ?? null
})

/**
 * Makes the instance a request describes, as the old App's provider did. It lives with the shell,
 * so a create that waits for Minecraft, then installs a project, survives the dialog closing.
 */
export class MakeInstance extends Command.Service<MakeInstance>()('shell/MakeInstance', {
	args: { request: NewInstanceRequest },
	success: Made,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Engine, Desktop, Modrinth]),
			([engine, desktop, modrinth]) =>
				({ request }) => {
					const make = Effect.gen(function* () {
						switch (request._tag) {
							case 'Custom': {
								const instanceId = newInstanceId()
								const { name, gameVersion, loader, loaderVersion, icon, project } = request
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
								if (project === null) {
									yield* engine.CreateInstanceDiscard(payload)
									return opened(instanceId)
								}
								const versionId = yield* versionFor(modrinth, project, request)
								yield* engine.CreateInstance(payload)
								yield* engine.InstallProjectWithDependencies({
									instanceId,
									projectId: project.projectId,
									versionId,
									contentType: contentTypeOf(project.projectType),
								})
								return opened(instanceId)
							}
							case 'Modpack': {
								const project = yield* modrinth.getProject(request.projectId)
								const versionId = request.versionId ?? project.versions.at(-1)
								if (versionId === undefined) return failed(`${project.title} has no versions`)
								const { skipNonEssentialWarnings } = yield* desktop.GetClientSettings()
								const pack = {
									projectId: project.id,
									versionId,
									title: project.title,
									iconUrl: project.rawIconUrl ?? project.iconUrl ?? null,
								}
								const started = yield* startModpackInstance(engine, pack, skipNonEssentialWarnings)
								return 'found' in started ? found(started.found) : opened(started.instanceId)
							}
							case 'DuplicateModpack': {
								const started = yield* startModpackInstance(engine, request.pack, true)
								return 'found' in started ? found(started.found) : opened(started.instanceId)
							}
							case 'ModpackFile': {
								const { path, confirmed } = request
								if (confirmed === null) {
									const pack = yield* findUnknownPack(engine, desktop, path)
									if (pack !== null) return { _tag: 'Unknown', pack } satisfies Made
								} else if (confirmed.dontShowAgain) {
									const settings = yield* desktop.GetClientSettings()
									yield* desktop.SetClientSettings({
										settings: { ...settings, warnOnUnknownModpacks: false },
									})
								}
								const instanceId = newInstanceId()
								yield* engine.CreateModpackInstanceDiscard({
									instanceId,
									location: { _tag: 'FromFile', path },
									link: null,
								})
								if (confirmed?.sandbox === true) yield* enableSandbox(engine, instanceId)
								return opened(instanceId)
							}
							case 'Import': {
								const [failures, ids] = yield* Effect.partition(
									request.picked,
									({ launcherType, basePath, folder }) => {
										const instanceId = newInstanceId()
										return Effect.as(
											engine.ImportInstanceDiscard({
												instanceId,
												launcherType,
												basePath,
												instanceFolder: folder,
											}),
											instanceId,
										).pipe(Effect.catchCause((cause) => Effect.fail(causeMessage(cause))))
									},
								)
								if (failures.length > 0) return failed([...new Set(failures)].join('\n'))
								// The old App opened the instance only when it imported just the one.
								return request.picked.length === 1 && ids[0] !== undefined ? opened(ids[0]) : stayed
							}
						}
					})
					return make.pipe(
						Effect.catchCause((cause) => Effect.succeed(failed(causeMessage(cause)))),
					)
				},
		),
	)
}

/** Opens the instance's page once the engine lists it, which follows a moment after its create starts. */
export class OpenInstance extends Command.Service<OpenInstance>()('shell/OpenInstance', {
	args: { instanceId: Schema.String },
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const router = yield* Router.Router
			return ({ instanceId }) =>
				engine.WatchInstances().pipe(
					Stream.filter((instances) => instances.some(({ id }) => id === instanceId)),
					Stream.runHead,
					Effect.timeoutOption(Duration.seconds(15)),
					Effect.ignore,
					Effect.andThen(
						router.navigate(AppRoute.InstanceContent.href({ params: { id: instanceId } })),
					),
					Effect.asVoid,
					Effect.catchCause((cause) => Effect.logWarning('Could not open the instance', cause)),
				)
		}),
	)
}

const NewInstanceMessage = UiSchema.TaggedEnum({
	Opened: { tab: NewInstanceTab },
	Closed: {},
	Create: { request: NewInstanceRequest },
	/** Installs a server project, and says so with a popup once it is ready to play. */
	InstallServer: { server: ServerInstall },
	InstalledServer: { server: ServerInstall, outcome: ServerInstallOutcome },
	ConfirmedDuplicate: {},
	DismissedDuplicate: {},
	ConfirmedUnknownPack: Confirmed.fields,
	DismissedUnknownPack: {},
	Made: { made: Made, projectId: Schema.NullOr(Schema.String) },
})

const NewInstanceValue = Schema.Struct({
	/** The tab the modal opened on, while it is open. */
	tab: Schema.NullOr(NewInstanceTab),
	/** Counts each opening, so the modal starts fresh each time and still animates out. */
	run: Schema.Number,
	/** A modpack the user already has, waiting for them to say whether to make another. */
	duplicate: Schema.NullOr(AlreadyInstalled),
	unknownPack: Schema.NullOr(UnknownPack),
	/** The warning about it is open: it keeps showing the pack while it fades out. */
	warning: Schema.Boolean,
	/** The server projects being installed, by project id. */
	installingServers: Schema.Array(Schema.String),
	/** The modpacks an instance is being started from, by project id. */
	startingModpacks: Schema.Array(Schema.String),
})

/**
 * The creation flow: anything in the App opens it with `$.send(NewInstance, OpenedNewInstance({ tab }))`,
 * and the dialog sends what to make with `CreateNewInstance`.
 */
export const NewInstance = Component.sharedKey({
	name: 'NewInstance',
	schema: NewInstanceValue,
	message: NewInstanceMessage,
	receives: [
		'Opened',
		'Closed',
		'Create',
		'InstallServer',
		'ConfirmedDuplicate',
		'DismissedDuplicate',
		'ConfirmedUnknownPack',
		'DismissedUnknownPack',
	],
})
export const {
	Opened: OpenedNewInstance,
	Closed: ClosedNewInstance,
	Create: CreateNewInstance,
	InstallServer,
	ConfirmedDuplicate: ConfirmedDuplicateInstance,
	DismissedDuplicate: DismissedDuplicateInstance,
	ConfirmedUnknownPack,
	DismissedUnknownPack,
} = NewInstanceMessage

/** The modpack a request makes an instance of, for its Install buttons to wait. */
const modpackOf = (request: NewInstanceRequest) =>
	request._tag === 'Modpack'
		? request.projectId
		: request._tag === 'DuplicateModpack'
			? request.pack.projectId
			: null

const makeOf = (request: NewInstanceRequest) =>
	MakeInstance.make({ request }).pipe(
		Command.map((made) => NewInstanceMessage.Made({ made, projectId: modpackOf(request) })),
	)

const starting = (request: NewInstanceRequest) => ({
	startingModpacks: (ids: ReadonlyArray<string>) => {
		const projectId = modpackOf(request)
		return projectId === null ? ids : [...ids, projectId]
	},
})

/**
 * Owns whether the creation modal is open and makes what it asks for, for everything `view` draws.
 * It adds no element.
 */
export const ProvideNewInstance = Html.component({
	name: 'NewInstance',
	model: NewInstanceValue,
	message: NewInstanceMessage,
	reads: { intl: I18n },
	shares: {
		key: NewInstance,
		value: ({ model }) => model,
		schema: NewInstanceValue,
		receives: [
			'Opened',
			'Closed',
			'Create',
			'InstallServer',
			'ConfirmedDuplicate',
			'DismissedDuplicate',
			'ConfirmedUnknownPack',
			'DismissedUnknownPack',
		],
	},
}).make({
	init: () => ({
		tab: null,
		run: 0,
		duplicate: null,
		unknownPack: null,
		warning: false,
		installingServers: [],
		startingModpacks: [],
	}),
	update: {
		Opened: ($, { tab }) => $.evolve({ tab, run: $.model.run + 1 }),
		Closed: ($) => $.evolve({ tab: null }),
		Create: ($, { request }) => $.evolve(starting(request)).run(makeOf(request)),
		InstallServer: ($, { server }) =>
			$.model.installingServers.includes(server.projectId)
				? $.model
				: $.evolve({ installingServers: (ids) => [...ids, server.projectId] }).run(
						InstallServerProject.make(server).pipe(
							Command.map((outcome) => NewInstanceMessage.InstalledServer({ server, outcome })),
						),
					),
		InstalledServer: ($, { server, outcome }) => {
			const done = $.evolve({
				installingServers: (ids) => ids.filter((id) => id !== server.projectId),
			})
			return outcome._tag === 'ServerInstalled'
				? done.send(Popups, AddedPopup.ServerInstalled(outcome))
				: done.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
								text: outcome.reason,
								type: 'error',
							},
						}),
					)
		},
		ConfirmedDuplicate: ($) => {
			const found = $.model.duplicate
			if (found === null) return $.model
			const { instanceId: _instanceId, name: _name, ...pack } = found
			const request: NewInstanceRequest = { _tag: 'DuplicateModpack', pack }
			return $.evolve({ duplicate: null, ...starting(request) }).run(makeOf(request))
		},
		DismissedDuplicate: ($) => $.evolve({ duplicate: null }),
		ConfirmedUnknownPack: ($, { sandbox, dontShowAgain }) => {
			const { unknownPack } = $.model
			if (unknownPack === null) return $.model
			const confirmed = { sandbox, dontShowAgain }
			return $.evolve({ warning: false }).run(
				makeOf({ _tag: 'ModpackFile', path: unknownPack.path, confirmed }),
			)
		},
		DismissedUnknownPack: ($) => $.evolve({ warning: false }),
		Made: ($, { made, projectId }) => {
			const done = $.evolve({ startingModpacks: (ids) => ids.filter((id) => id !== projectId) })
			switch (made._tag) {
				case 'Opened':
					return done.run(OpenInstance.make({ instanceId: made.instanceId }).pipe(Command.asNoop))
				case 'Stayed':
					return done
				case 'Found':
					return done.evolve({ duplicate: made.found })
				case 'Unknown':
					return done.evolve({ unknownPack: made.pack, warning: true })
				case 'Failed':
					return done.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
								text: made.reason,
								type: 'error',
							},
						}),
					)
			}
		},
	},
	parts: () => ({}),
})

/** What `ProvideNewInstance` runs, for whoever mounts it to provide. */
export const NewInstanceLayer = Layer.mergeAll(
	MakeInstance.layer,
	OpenInstance.layer,
	InstallServerProject.layer,
)
