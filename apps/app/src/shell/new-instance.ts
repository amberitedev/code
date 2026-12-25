import { Engine } from '@amberite/client-runtime/engine'
import { IconConfig, ImportLauncherType, ModLoader } from '@amberite/contracts/engine'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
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
import { AppRoute } from '../routes.ts'
import { AddedPopup, Popups } from './popups.ts'

const messages = defineMessages({
	failed: { id: 'app.new-instance.failed', defaultMessage: 'Could not create the instance' },
	installFailed: { id: 'browse.install-failed', defaultMessage: 'Could not install {project}' },
})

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
	Modpack: { pack: ModpackPack, duplicate: Schema.Boolean },
	ModpackFile: { path: Schema.String },
	Import: { picked: Schema.Array(Ticked) },
})
export type NewInstanceRequest = typeof NewInstanceRequest.Type

/** What making an instance came to: where to go, a pack to confirm, or why not. */
const Made = Schema.TaggedUnion({
	Opened: { instanceId: Schema.String },
	Stayed: {},
	Found: { found: AlreadyInstalled },
	Failed: { reason: Schema.String },
})
type Made = typeof Made.Type

const opened = (instanceId: string): Made => ({ _tag: 'Opened', instanceId })
const stayed: Made = { _tag: 'Stayed' }
const found = (pack: typeof AlreadyInstalled.Type): Made => ({ _tag: 'Found', found: pack })

const contentTypeOf = (projectType: string) =>
	(['mod', 'plugin', 'datapack', 'resourcepack', 'shader'] as const).find(
		(type) => type === projectType,
	) ?? 'mod'

/**
 * Makes the instance a request describes, as the old App's provider did. It lives with the shell,
 * so a create that waits for Minecraft, then installs a project, survives the dialog closing.
 */
export class MakeInstance extends Command.Service<MakeInstance>()('shell/MakeInstance', {
	args: { request: NewInstanceRequest },
	success: Made,
}) {
	static readonly layer = this.toLayer(
		Effect.map(Engine, (engine) => ({ request }) => {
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
						yield* engine.CreateInstance(payload)
						yield* engine.InstallProjectWithDependencies({
							instanceId,
							projectId: project.projectId,
							versionId: project.versionId,
							contentType: contentTypeOf(project.projectType),
						})
						return opened(instanceId)
					}
					case 'Modpack': {
						const started = yield* startModpackInstance(engine, request.pack, request.duplicate)
						return 'found' in started ? found(started.found) : opened(started.instanceId)
					}
					case 'ModpackFile': {
						const instanceId = newInstanceId()
						yield* engine.CreateModpackInstanceDiscard({
							instanceId,
							location: { _tag: 'FromFile', path: request.path },
							link: null,
						})
						return opened(instanceId)
					}
					case 'Import': {
						const ids = yield* Effect.forEach(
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
								)
							},
						)
						// The old App opened the instance only when it imported just the one.
						return ids.length === 1 && ids[0] !== undefined ? opened(ids[0]) : stayed
					}
				}
			})
			return make.pipe(
				Effect.catchCause((cause) =>
					Effect.succeed<Made>({ _tag: 'Failed', reason: causeMessage(cause) }),
				),
			)
		}),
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
	/** `project` starts the custom setup from it, as the install dialog's "New instance" does. */
	Opened: { tab: NewInstanceTab, project: Schema.optionalKey(PickedProject) },
	Closed: {},
	Create: { request: NewInstanceRequest },
	/** Installs a server project, and says so with a popup once it is ready to play. */
	InstallServer: { server: ServerInstall },
	InstalledServer: { server: ServerInstall, outcome: ServerInstallOutcome },
	ConfirmedDuplicate: {},
	DismissedDuplicate: {},
	Made: { made: Made, request: NewInstanceRequest },
	Navigated: {},
})

const NewInstanceValue = Schema.Struct({
	/** The tab the modal opened on, while it is open. */
	tab: Schema.NullOr(NewInstanceTab),
	project: Schema.NullOr(PickedProject),
	/** Counts each opening, so the modal starts fresh each time and still animates out. */
	run: Schema.Number,
	/** A modpack the user already has, waiting for them to say whether to make another. */
	duplicate: Schema.NullOr(AlreadyInstalled),
	/** The server projects being installed, by project id. */
	installingServers: Schema.Array(Schema.String),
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
	],
})
export const {
	Opened: OpenedNewInstance,
	Closed: ClosedNewInstance,
	Create: CreateNewInstance,
	InstallServer,
	ConfirmedDuplicate: ConfirmedDuplicateInstance,
	DismissedDuplicate: DismissedDuplicateInstance,
} = NewInstanceMessage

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
		],
	},
}).make({
	init: () => ({ tab: null, project: null, run: 0, duplicate: null, installingServers: [] }),
	update: {
		Opened: ($, { tab, project }) =>
			$.set({ ...$.model, tab, project: project ?? null, run: $.model.run + 1 }),
		Closed: ($) => $.evolve({ tab: null }),
		Create: ($, { request }) =>
			$.run(
				MakeInstance.make({ request }).pipe(
					Command.map((made) => NewInstanceMessage.Made({ made, request })),
				),
			),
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
								title: $.reads.intl.formatMessage(messages.installFailed, { project: server.name }),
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
			return $.evolve({ duplicate: null }).run(
				MakeInstance.make({ request: { _tag: 'Modpack', pack, duplicate: true } }).pipe(
					Command.map((made) =>
						NewInstanceMessage.Made({
							made,
							request: { _tag: 'Modpack', pack, duplicate: true },
						}),
					),
				),
			)
		},
		DismissedDuplicate: ($) => $.evolve({ duplicate: null }),
		Made: ($, { made }) => {
			switch (made._tag) {
				case 'Opened':
					return $.run(OpenInstance.make({ instanceId: made.instanceId }).pipe(Command.asNoop))
				case 'Stayed':
					return $.model
				case 'Found':
					return $.evolve({ duplicate: made.found })
				case 'Failed':
					return $.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.failed),
								text: made.reason,
								type: 'error',
							},
						}),
					)
			}
		},
		Navigated: ($) => $.model,
	},
	parts: () => ({}),
})

/** What `ProvideNewInstance` runs, for whoever mounts it to provide. */
export const NewInstanceLayer = Layer.mergeAll(
	MakeInstance.layer,
	OpenInstance.layer,
	InstallServerProject.layer,
)
