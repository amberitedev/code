import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { ModLoader } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { LoadingIndicator } from '@amberite/ui/components/base/LoadingIndicator'
import { ArchiveInput } from '@amberite/ui/components/flows/creation-flow-modal/ArchiveInput'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import RotateCounterClockwiseIcon from '@modrinth/assets/icons/rotate-counter-clockwise.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../../components/InstanceIcon.ts'
import {
	freshChoice,
	GameVersionField,
	LoaderChoice,
	LoaderFields,
	loaderVersionId,
	pickedGameVersion,
} from '../../../creation/LoaderFields.ts'
import { PickedProjectCard } from '../../../creation/PickedProjectCard.ts'
import { ProjectSearch } from '../../../creation/ProjectSearch.ts'
import { TypeStep } from '../../../creation/TypeStep.ts'
import { InlineBackup } from '../../../installation/InlineBackup.ts'
import { PickModpackFile } from '../../../installation/modpack.ts'
import { serverLoaders } from '../../../playing/newInstance.ts'
import { GameVersions, LoaderGameVersions, LoaderVersions } from '../../../playing/versions.ts'
import { PickedProject } from '../../../shell/new-instance.ts'
import { savedProperties } from '../../properties.ts'
import { SetupPlan } from '../../setUpServer.ts'
import { initialWorld, savedWorld, WorldChanges } from '../../world.ts'
import { ServerProperties } from '../settings/calls.ts'
import { UploadingPack } from './UploadingPack.ts'
import { WorldFields } from './WorldFields.ts'

const messages = defineMessages({
	setUp: { id: 'creation-flow.title.set-up-server', defaultMessage: 'Set up server' },
	reset: { id: 'creation-flow.title.reset-server', defaultMessage: 'Reset server' },
	chooseInstance: {
		id: 'creation-flow.title.select-instance',
		defaultMessage: 'Choose an instance',
	},
	setupButton: { id: 'creation-flow.button.setup-server', defaultMessage: 'Setup server' },
	searchInstance: {
		id: 'creation-flow.modal.select-instance.search-placeholder',
		defaultMessage: 'Search instance',
	},
	noInstances: {
		id: 'creation-flow.modal.select-instance.no-instances',
		defaultMessage: 'No instances found',
	},
	instancesUnread: {
		id: 'creation-flow.modal.select-instance.load-failed',
		defaultMessage: 'Could not load your instances',
	},
	noInstancesYet: {
		id: 'creation-flow.modal.select-instance.no-instances-yet',
		defaultMessage: 'You have no instances yet',
	},
	select: {
		id: 'creation-flow.modal.select-instance.select-button',
		defaultMessage: 'Select',
	},
	fileLabel: {
		id: 'creation-flow.modal.uploading.mrpack-file-label',
		defaultMessage: '.mrpack file',
	},
	homeAddress: {
		id: 'servers.home-address-notice',
		defaultMessage: 'People who join this server can see your home address.',
	},
	beforeReset: {
		id: 'creation-flow.modal.final-config.backup.before-reset-server.name',
		defaultMessage: 'Before reset server',
	},
})

/** What the first step chose. `Loader` and `Project` go on to pick a loader. */
const Source = Schema.TaggedUnion({
	Vanilla: {},
	Loader: {},
	Project: { project: PickedProject },
	Modpack: { versionId: Schema.String, title: Schema.String },
	ModpackFile: { path: Schema.String },
	Instance: { id: Schema.String, name: Schema.String },
})
type Source = typeof Source.Type

const Message = UiSchema.TaggedEnum({
	Opened: {},
	WentTo: { stage: Schema.Literals(['type', 'instance', 'custom']) },
	PickedProject: { project: PickedProject },
	PickedSource: { source: Source },
	ClickedBrowse: {},
	ClickedUpload: {},
	PickedFile: { path: Schema.NullOr(Schema.String) },
	SearchedInstance: { search: Schema.String },
	ChangedChoice: { choice: LoaderChoice },
	ClickedContinue: {},
	ClickedBack: {},
	ChangedWorld: { changes: WorldChanges },
	ChangedBackingUp: { busy: Schema.Boolean },
	ClickedFinish: { plan: SetupPlan },
	RequestedClose: {},
})

const ServerSetupEvents = UiSchema.TaggedEnum({
	/** `world` has only what the user changed when a server starts over. */
	Finished: { plan: SetupPlan, world: WorldChanges },
	/** The user wants to look for a project in Browse. */
	Browse: {},
	/** The user backed out. The parent sets `open` false. */
	Closed: {},
})

const FlowInstance = Schema.Struct({ id: Schema.String, name: Schema.String })

const Props = Schema.Struct({
	open: Schema.Boolean,
	/** The server that starts over, or null to set up one that has nothing. */
	reset: Schema.NullOr(Schema.Struct({ coreId: Schema.String, serverId: Schema.String })),
	/** What the custom setup starts on. */
	initial: Schema.NullOr(
		Schema.Struct({ loader: ModLoader, gameVersion: Schema.NullOr(Schema.String) }),
	),
	/** The instance to set it up from, which skips to the last step. */
	instance: Schema.NullOr(FlowInstance),
	/** The project picked in Browse to set it up with, which skips the first step. */
	project: Schema.optional(Schema.NullOr(PickedProject)),
	/** The parent is doing what `Finished` asked. */
	running: Schema.Boolean,
})

const Model = Schema.Struct({
	stage: Schema.Literals(['type', 'instance', 'custom', 'world']),
	source: Source,
	choice: LoaderChoice,
	/** What the user changed. */
	world: WorldChanges,
	search: Schema.String,
	backingUp: Schema.Boolean,
})

/** Where picking a project leads: a modpack brings its own loader, any other asks for one. */
const withProject = (project: PickedProject): Partial<typeof Model.Type> =>
	project.projectType !== 'modpack'
		? {
				source: { _tag: 'Project', project },
				choice: freshChoice(project.loaders[0] ?? 'fabric'),
				stage: 'custom',
			}
		: project.versionId === null
			? {}
			: {
					source: { _tag: 'Modpack', versionId: project.versionId, title: project.title },
					stage: 'world',
				}

const fresh = ({ initial, instance, project }: typeof Props.Type): typeof Model.Type => ({
	stage: instance === null ? 'type' : 'world',
	source: instance === null ? { _tag: 'Loader' } : { _tag: 'Instance', ...instance },
	choice: {
		...freshChoice(initial?.loader ?? 'fabric'),
		gameVersion: initial?.gameVersion ?? null,
	},
	world: {},
	search: '',
	backingUp: false,
	...(project ? withProject(project) : {}),
})

const contentLoaders = serverLoaders.filter((loader) => loader !== 'vanilla')

const filename = (path: string) => path.split(/[\\/]/).at(-1) ?? path

/** Vanilla has no loader to pick, so its game version is asked for with the world. */
const choiceOf = ({ source, choice }: typeof Model.Type): LoaderChoice =>
	source._tag === 'Vanilla' ? { ...choice, loader: 'vanilla' } : choice

const offerOf = (
	{ source }: typeof Model.Type,
	queries: Pick<Parameters<typeof pickedGameVersion>[1], 'gameVersions' | 'loaderGameVersions'>,
) => ({
	gameVersions: queries.gameVersions,
	loaderGameVersions: queries.loaderGameVersions,
	projectVersions: source._tag === 'Project' ? source.project.gameVersions : [],
	server: true,
})

/**
 * The old setup of a server: choose how to start (a project, an instance, an `.mrpack`, a loader or
 * vanilla), then the world it starts with. The parent makes it, and keeps this open meanwhile.
 */
export const ServerSetup = Html.component({
	name: 'ServerSetup',
	props: Props,
	model: Model,
	message: Message,
	events: ServerSetupEvents,
	reads: { intl: I18n },
	queries: {
		gameVersions: { query: GameVersions, args: ({ props }) => (props.open ? {} : undefined) },
		loaderGameVersions: {
			query: LoaderGameVersions,
			args: ({ props, model }) => {
				const { loader } = choiceOf(model)
				return !props.open || loader === 'vanilla' ? undefined : { loader }
			},
		},
		loaderVersions: {
			query: LoaderVersions,
			args: ({ props, model, queries }) => {
				const choice = choiceOf(model)
				const gameVersion = pickedGameVersion(choice, offerOf(model, queries))
				return !props.open || choice.loader === 'vanilla' || gameVersion === undefined
					? undefined
					: { loader: choice.loader, gameVersion }
			},
		},
		instances: {
			query: LocalInstances,
			args: ({ model }) => (model.stage === 'instance' ? {} : undefined),
		},
		properties: {
			query: ServerProperties,
			args: ({ props: { open, reset } }) => (open && reset !== null ? reset : undefined),
		},
	},
})
	.make({
		init: ($) => fresh($.props),
		subscriptions: ({ props }) => [
			Subscription.make('open', props.open, (open) =>
				open ? Stream.make(Message.Opened()) : Stream.empty,
			),
		],
		update: {
			Opened: ($) => fresh($.props),
			WentTo: ($, { stage }) =>
				$.evolve({ stage, ...(stage === 'custom' ? { source: { _tag: 'Loader' } } : {}) }),
			PickedProject: ($, { project }) => $.set({ ...$.model, ...withProject(project) }),
			PickedSource: ($, { source }) => $.evolve({ source, stage: 'world' }),
			ClickedBrowse: ($) => $.emit(ServerSetupEvents.Browse()),
			ClickedUpload: ($) =>
				$.run(PickModpackFile.make().pipe(Command.map((path) => Message.PickedFile({ path })))),
			PickedFile: ($, { path }) =>
				path === null
					? $.model
					: $.evolve({ source: { _tag: 'ModpackFile', path }, stage: 'world' }),
			SearchedInstance: ($, { search }) => $.evolve({ search }),
			ChangedChoice: ($, { choice }) => $.evolve({ choice }),
			ClickedContinue: ($) => $.evolve({ stage: 'world' }),
			ClickedBack: ($) => {
				const { stage, source } = $.model
				if (stage === fresh($.props).stage) return $.emit(ServerSetupEvents.Closed())
				// A backup it leaves running no longer reports its end here.
				return $.evolve({
					backingUp: false,
					stage:
						stage !== 'world'
							? 'type'
							: source._tag === 'Instance'
								? 'instance'
								: source._tag === 'Loader' || source._tag === 'Project'
									? 'custom'
									: 'type',
				})
			},
			ChangedWorld: ($, { changes }) => $.evolve({ world: (world) => ({ ...world, ...changes }) }),
			ChangedBackingUp: ($, { busy }) => $.evolve({ backingUp: busy }),
			ClickedFinish: ($, { plan }) =>
				$.emit(
					ServerSetupEvents.Finished({
						plan,
						world: $.props.reset === null ? { ...initialWorld, ...$.model.world } : $.model.world,
					}),
				),
			RequestedClose: ($) => $.emit(ServerSetupEvents.Closed()),
		},
		view: (h, model) => {
			const { intl } = h.reads
			const t = intl.formatMessage
			const { open, reset, running } = h.props
			const { stage, source } = model
			const choice = choiceOf(model)
			const offer = offerOf(model, h.queries)
			const gameVersion = pickedGameVersion(choice, offer)
			const loaderVersion = loaderVersionId(choice, h.queries.loaderVersions)
			const installation =
				gameVersion === undefined || (choice.loader !== 'vanilla' && loaderVersion === null)
					? null
					: { loader: choice.loader, gameVersion, loaderVersion }
			const onChange = (changed: LoaderChoice) => Message.ChangedChoice({ choice: changed })

			const plan = Source.match(source, {
				Vanilla: () => installation && SetupPlan.cases.Loader.make({ installation }),
				Loader: () => installation && SetupPlan.cases.Loader.make({ installation }),
				Project: ({ project }) =>
					installation && SetupPlan.cases.Project.make({ project, installation }),
				Modpack: ({ versionId, title }) => SetupPlan.cases.Modpack.make({ versionId, title }),
				ModpackFile: ({ path }) => SetupPlan.cases.ModpackFile.make({ path }),
				Instance: ({ id, name }) => SetupPlan.cases.Instance.make({ id, name }),
			})

			const typeStep = () =>
				TypeStep(h, {
					intl,
					title: 'serverTitle',
					search: ProjectSearch(h, {
						key: 'search',
						props: { server: true },
						onEmit: { Picked: ({ project }) => Message.PickedProject({ project }) },
					}),
					options: [
						...(reset === null
							? [['fromInstance', Message.WentTo({ stage: 'instance' })] as const]
							: []),
						['browse', Message.ClickedBrowse()],
						['custom', Message.WentTo({ stage: 'custom' })],
						['upload', Message.ClickedUpload()],
						['vanilla', Message.PickedSource({ source: { _tag: 'Vanilla' } })],
					],
					picking: h.isRunning(PickModpackFile),
					disabled: running,
				})

			const instanceStep = () => {
				const ready = AsyncResult.isSuccess(h.queries.instances)
				const instances = AsyncResult.getOrElse(h.queries.instances, () => []).filter(
					({ installStage, quarantined }) => installStage === 'installed' && !quarantined,
				)
				const query = model.search.trim().toLowerCase()
				const shown = instances.filter(({ name }) => name.toLowerCase().includes(query))
				return h.div
					.key('instance')
					.class('-mx-6 -mt-6 flex h-[400px] flex-col gap-3 overflow-y-auto bg-surface-2 py-4')
					.children(
						h.div.class('flex px-6').children(
							Input(h, {
								key: 'search',
								value: model.search,
								icon: SearchIcon,
								wrapperClass: 'flex-1',
								placeholder: t(messages.searchInstance),
								onInput: (value) => Message.SearchedInstance({ search: String(value ?? '') }),
							}),
						),
						AsyncResult.isFailure(h.queries.instances)
							? h.div
									.class('flex items-center justify-center py-12 text-secondary')
									.children(t(messages.instancesUnread))
							: !ready
								? h.div
										.class('flex items-center justify-center py-12')
										.children(LoadingIndicator(h))
								: shown.length === 0
									? h.div
											.class('flex items-center justify-center py-12 text-secondary')
											.children(
												t(instances.length === 0 ? messages.noInstancesYet : messages.noInstances),
											)
									: h.div.class('flex flex-col gap-1').children(
											shown.map(({ id, name, iconPath }) =>
												h.div
													.key(id)
													.class(
														'flex items-center justify-between gap-2 px-6 py-1.5 hover:bg-surface-3',
													)
													.children(
														h.div
															.class('flex min-w-0 items-center gap-2.5 overflow-hidden')
															.children(
																InstanceIcon(h, {
																	key: id,
																	props: { instanceId: id, name, iconPath, size: '2rem' },
																}),
																h.span.class('truncate font-semibold text-contrast').children(name),
															),
														Button(h)
															.on(
																'click',
																Message.PickedSource({ source: { _tag: 'Instance', id, name } }),
															)
															.children(t(messages.select)),
													),
											),
										),
					)
			}

			const customStep = () => {
				const project = source._tag === 'Project' ? source.project : null
				const loaders =
					project === null || project.loaders.length === 0 ? contentLoaders : project.loaders
				return h.div
					.key('custom')
					.class('flex flex-col gap-6')
					.children(
						project !== null && PickedProjectCard(h, { intl, project, version: true }),
						LoaderFields(h, {
							intl,
							choice,
							offer,
							loaders,
							supported: loaders,
							projectType: project?.projectType,
							loaderVersions: h.queries.loaderVersions,
							onChange,
						}),
					)
			}

			const worldStep = () =>
				h.div
					.key('world')
					.class('flex flex-col gap-6')
					.children(
						source._tag === 'Vanilla' && GameVersionField(h, { intl, choice, offer, onChange }),
						reset !== null && AsyncResult.isInitial(h.queries.properties)
							? h.div.class('flex justify-center py-6').children(LoadingIndicator(h))
							: WorldFields(h, {
									intl,
									world: {
										...(AsyncResult.isSuccess(h.queries.properties)
											? savedWorld(savedProperties(h.queries.properties.value))
											: initialWorld),
										...model.world,
									},
									fresh: reset === null,
									onChange: (changes) => Message.ChangedWorld({ changes }),
								}),
						reset === null &&
							h.p.class('m-0 text-sm leading-5 text-secondary').children(t(messages.homeAddress)),
						reset !== null &&
							InlineBackup(h, {
								key: 'backup',
								props: {
									of: { _tag: 'Server', ...reset },
									name: t(messages.beforeReset),
									shiftSkips: false,
								},
								onEmit: { Busy: ({ busy }) => Message.ChangedBackingUp({ busy }) },
							}),
					)

			const uploading = running && source._tag === 'ModpackFile'
			const uploadingStep = (path: string) =>
				h.div
					.key('uploading')
					.class('flex flex-col gap-6')
					.children(
						h.div.class('flex flex-col gap-2').children(
							h.span.class('font-semibold text-contrast').children(t(messages.fileLabel)),
							ArchiveInput(h, {
								intl,
								filename: filename(path),
								accept: ['.mrpack'],
								disabled: true,
								onChange: () => Message.PickedFile({ path: null }),
							}),
						),
						UploadingPack(h, { intl }),
					)

			return NewModal(h, {
				props: {
					open,
					maxWidth: uploading ? '544px' : '560px',
					width: uploading ? '544px' : '560px',
					scrollable: true,
					maxContentHeight: '72vh',
					hasActions: true,
					disableClose: running && (uploading || reset === null),
					...(reset === null ? {} : { fade: 'danger' as const }),
				},
				onEmit: { Hide: () => Message.RequestedClose(), AfterHide: () => undefined },
				slots: {
					title: h.span
						.class('text-lg font-bold text-contrast sm:text-xl')
						.children(
							t(
								stage === 'instance'
									? messages.chooseInstance
									: reset === null
										? messages.setUp
										: messages.reset,
							),
						),
					body: h.div.children(
						uploading
							? uploadingStep(source.path)
							: stage === 'type'
								? typeStep()
								: stage === 'instance'
									? instanceStep()
									: stage === 'custom'
										? customStep()
										: worldStep(),
					),
					actions:
						stage !== 'type' &&
						h.div.class('mt-4 flex flex-col justify-end gap-2 sm:flex-row').children(
							Button(h, { type: 'outlined', disabled: running })
								.on('click', Message.ClickedBack())
								.children(LeftArrowIcon(h), t(commonMessages.backButton)),
							stage === 'custom' &&
								Button(h, { type: 'colored', color: 'brand', disabled: installation === null })
									.on('click', Message.ClickedContinue())
									.children(t(commonMessages.continueButton), RightArrowIcon(h)),
							stage === 'world' &&
								Button(h, {
									type: 'colored',
									color: reset === null ? 'brand' : 'red',
									disabled: plan === null || model.backingUp || uploading,
									loading: running && !uploading,
								})
									.on('click', () => (plan === null ? undefined : Message.ClickedFinish({ plan })))
									.children(
										reset === null ? PlusIcon(h) : RotateCounterClockwiseIcon(h),
										t(reset === null ? messages.setupButton : commonMessages.resetServerButton),
									),
						),
				},
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				GameVersions.layer,
				LoaderGameVersions.layer,
				LoaderVersions.layer,
				LocalInstances.layer,
				PickModpackFile.layer,
				ServerProperties.layer,
			),
		),
	)
