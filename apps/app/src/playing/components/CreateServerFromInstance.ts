import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { Combobox } from '@amberite/ui/components/base/Combobox'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { Textarea } from '@amberite/ui/components/base/inputs/Textarea'
import { SegmentedControl } from '@amberite/ui/components/base/SegmentedControl'
import { Toggle } from '@amberite/ui/components/base/Toggle'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { notifyHomeAddressOnce } from '@amberite/ui/utils/home-address-notice'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import LeftArrowIcon from '@modrinth/assets/icons/left-arrow.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SettingsIcon from '@modrinth/assets/icons/settings.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { AddCore } from '../../servers/components/AddCore.ts'

const messages = defineMessages({
	chooseCore: { id: 'instance.linked-servers.choose-core', defaultMessage: 'Choose a Core' },
	title: { id: 'creation-flow.title.set-up-server', defaultMessage: 'Set up server' },
	setup: { id: 'creation-flow.button.setup-server', defaultMessage: 'Setup server' },
	gamemode: { id: 'creation-flow.modal.final-config.gamemode.label', defaultMessage: 'Gamemode' },
	survival: {
		id: 'creation-flow.modal.final-config.gamemode.survival',
		defaultMessage: 'Survival',
	},
	creative: {
		id: 'creation-flow.modal.final-config.gamemode.creative',
		defaultMessage: 'Creative',
	},
	hardcore: {
		id: 'creation-flow.modal.final-config.gamemode.hardcore',
		defaultMessage: 'Hardcore',
	},
	difficulty: {
		id: 'creation-flow.modal.final-config.difficulty.label',
		defaultMessage: 'Difficulty',
	},
	peaceful: {
		id: 'creation-flow.modal.final-config.difficulty.peaceful',
		defaultMessage: 'Peaceful',
	},
	easy: { id: 'creation-flow.modal.final-config.difficulty.easy', defaultMessage: 'Easy' },
	normal: { id: 'creation-flow.modal.final-config.difficulty.normal', defaultMessage: 'Normal' },
	hard: { id: 'creation-flow.modal.final-config.difficulty.hard', defaultMessage: 'Hard' },
	worldType: {
		id: 'creation-flow.modal.final-config.world-type.label',
		defaultMessage: 'World type',
	},
	worldTypeDefault: {
		id: 'creation-flow.modal.final-config.world-type.default',
		defaultMessage: 'Default',
	},
	worldTypeSuperflat: {
		id: 'creation-flow.modal.final-config.world-type.superflat',
		defaultMessage: 'Superflat',
	},
	worldTypeLargeBiomes: {
		id: 'creation-flow.modal.final-config.world-type.large-biomes',
		defaultMessage: 'Large Biomes',
	},
	worldTypeAmplified: {
		id: 'creation-flow.modal.final-config.world-type.amplified',
		defaultMessage: 'Amplified',
	},
	worldTypeSingleBiome: {
		id: 'creation-flow.modal.final-config.world-type.single-biome',
		defaultMessage: 'Single Biome',
	},
	seed: { id: 'creation-flow.modal.final-config.world-seed.label', defaultMessage: 'World seed' },
	optional: {
		id: 'creation-flow.modal.final-config.world-seed.optional',
		defaultMessage: '(Optional)',
	},
	seedPlaceholder: {
		id: 'creation-flow.modal.final-config.world-seed.placeholder',
		defaultMessage: 'Enter world seed',
	},
	seedDescription: {
		id: 'creation-flow.modal.final-config.world-seed.description',
		defaultMessage: 'Leave blank for a random seed.',
	},
	additional: {
		id: 'creation-flow.modal.final-config.additional-settings.title',
		defaultMessage: 'Additional settings',
	},
	structures: {
		id: 'creation-flow.modal.final-config.generate-structures.label',
		defaultMessage: 'Generate structures',
	},
	structuresDescription: {
		id: 'creation-flow.modal.final-config.generate-structures.description',
		defaultMessage:
			'Controls whether villages, strongholds, and other structures generate in new chunks.',
	},
	generator: {
		id: 'creation-flow.modal.final-config.generator-settings.label',
		defaultMessage: 'Generator settings',
	},
	generatorDefault: {
		id: 'creation-flow.modal.final-config.generator-settings.default',
		defaultMessage: 'Default',
	},
	generatorFlat: {
		id: 'creation-flow.modal.final-config.generator-settings.flat',
		defaultMessage: 'Flat',
	},
	generatorCustom: {
		id: 'creation-flow.modal.final-config.generator-settings.custom',
		defaultMessage: 'Custom',
	},
	generatorJson: {
		id: 'creation-flow.modal.final-config.generator-settings-json.placeholder',
		defaultMessage: 'Enter generator settings JSON',
	},
	generatorDescription: {
		id: 'creation-flow.modal.final-config.generator-settings.description',
		defaultMessage: 'Used for advanced world customization such as custom Superflat layers.',
	},
	failedTitle: {
		id: 'instance.linked-servers.create.failed-title',
		defaultMessage: 'Could not create the server',
	},
	uploadFailedTitle: {
		id: 'instance.linked-servers.create.upload-failed-title',
		defaultMessage: 'Server created, but not set up',
	},
	uploadFailedText: {
		id: 'instance.linked-servers.create.upload-failed-text',
		defaultMessage: 'The instance could not be sent to it. Push an update to try again.',
	},
	eula: {
		id: 'instance.linked-servers.create.eula',
		defaultMessage:
			"To run Minecraft servers on this Core, you have to accept Mojang's End User License Agreement.",
	},
	readEula: {
		id: 'instance.linked-servers.create.read-eula',
		defaultMessage: 'Read the Minecraft EULA',
	},
	acceptEula: {
		id: 'instance.linked-servers.create.accept-eula',
		defaultMessage: 'Accept and create',
	},
})

const GAMEMODES = ['survival', 'creative', 'hardcore'] as const
const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'] as const
const WORLD_TYPES = [
	'minecraft:normal',
	'minecraft:flat',
	'minecraft:large_biomes',
	'minecraft:amplified',
	'minecraft:single_biome_surface',
] as const
const GENERATORS = ['default', 'flat', 'custom'] as const

/** The world the server starts with, as the final step of the old server setup asked for it. */
const World = Schema.Struct({
	gamemode: Schema.Literals(GAMEMODES),
	difficulty: Schema.Literals(DIFFICULTIES),
	worldType: Schema.Literals(WORLD_TYPES),
	seed: Schema.String,
	structures: Schema.Boolean,
	generator: Schema.Literals(GENERATORS),
	generatorCustom: Schema.String,
})
type World = typeof World.Type

const initialWorld: World = {
	gamemode: 'survival',
	difficulty: 'normal',
	worldType: 'minecraft:normal',
	seed: '',
	structures: true,
	generator: 'default',
	generatorCustom: '',
}

const Message = UiSchema.TaggedEnum({
	PickedCore: { coreId: Schema.String },
	AddedCore: {},
	HidAddCore: {},
	ChangedWorld: { world: World },
	ClickedSetup: {},
	ClickedBack: {},
	ClickedAcceptEula: {},
	NeedsEula: { url: Schema.String },
	Created: {},
	NotSetUp: {},
	Failed: { message: Schema.String },
	Hid: {},
})

const CreateServerFromInstanceEvents = UiSchema.TaggedEnum({
	/** It closed, made or not. The parent sets `open` false. */
	Hide: {},
})

/**
 * Makes a server on the Core from the instance: the empty server first, then the instance's share
 * (made if it has none) is sent to it with the world's properties. If sending fails the server
 * stays, and pushing an update from the instance sends it again.
 */
class CreateServerFromInstance extends Command.Service<CreateServerFromInstance>()(
	'playing/CreateServerFromInstance',
	{
		args: {
			coreId: Schema.String,
			instanceId: Schema.String,
			instanceName: Schema.String,
			world: World,
			acceptEula: Schema.Boolean,
		},
		success: Message,
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const cores = yield* Cores
			return ({ coreId, instanceId, instanceName, world, acceptEula }) =>
				Effect.scoped(
					Effect.gen(function* () {
						const core = yield* cores.client(coreId)
						if (acceptEula) yield* core.AcceptEula()
						const created = yield* core.CreateServer({ name: instanceName }).pipe(
							Effect.map(({ serverId }) => serverId),
							Effect.catchTags({ EulaNotAccepted: () => Effect.succeed(null) }),
						)
						if (created === null) {
							const { url } = yield* core.GetEula()
							return Message.NeedsEula({ url })
						}
						const hardcore = world.gamemode === 'hardcore'
						const push = Effect.gen(function* () {
							const share = yield* engine.EnsureSharedInstance({ instanceId })
							yield* core.SetProperties({
								serverId: created,
								known: {
									allowCheats: null,
									allowFlight: null,
									difficulty: world.difficulty,
									enforceWhitelist: null,
									forceGamemode: null,
									gamemode: hardcore ? 'survival' : world.gamemode,
									generateStructures: String(world.structures),
									generatorSettings:
										world.generator === 'flat'
											? ''
											: world.generator === 'custom' && world.generatorCustom !== ''
												? world.generatorCustom
												: null,
									hardcore: String(hardcore),
									levelSeed: world.seed === '' ? null : world.seed,
									levelType: world.worldType,
									maxPlayers: null,
									maxTickTime: null,
									motd: null,
									pauseWhenEmptySeconds: null,
									playerIdleTimeout: null,
									requireResourcePack: null,
									resourcePack: null,
									resourcePackId: null,
									resourcePackSha1: null,
									simulationDistance: null,
									spawnProtection: null,
									syncChunkWrites: null,
									viewDistance: null,
									whiteList: null,
								},
								custom: {},
							})
							yield* core.FollowInstance({
								serverId: created,
								instanceId,
								instanceName,
								sharedInstanceId: share.id,
								restart: false,
							})
						})
						return yield* push.pipe(
							Effect.as(Message.Created()),
							Effect.catchCause(() => Effect.succeed(Message.NotSetUp())),
						)
					}),
				).pipe(
					Effect.matchCause({
						onSuccess: (message) => message,
						onFailure: (cause) => Message.Failed({ message: causeMessage(cause) }),
					}),
				)
		}),
	)
}

/**
 * Creates a server from an instance, the old server setup opened at its last step (world
 * settings), since the instance already decides the game version, loader and content. Asks for a
 * Core first: to add one when the account has none, to choose one when it has several.
 */
const CreateServerFromInstanceNoDeps = Html.component({
	name: 'CreateServerFromInstance',
	props: Schema.Struct({
		open: Schema.Boolean,
		instanceId: Schema.String,
		instanceName: Schema.String,
		/** Shared instances tell the user once that players see their home address. */
		shared: Schema.Boolean,
	}),
	model: Schema.Struct({
		coreId: Schema.NullOr(Schema.String),
		/** A Core was just added from here, so the setup goes on to its steps. */
		addedCore: Schema.Boolean,
		world: World,
		/** The EULA's link, while the Core waits for it to be accepted. */
		eula: Schema.NullOr(Schema.String),
	}),
	message: Message,
	events: CreateServerFromInstanceEvents,
	reads: { intl: I18n },
	queries: { cores: { query: AccountCores, args: () => ({}) } },
}).make({
	init: () => ({ coreId: null, addedCore: false, world: initialWorld, eula: null }),
	update: ($, message) => {
		const intl = $.reads.intl
		const notify = (title: string, text: string | undefined) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: { title, ...(text === undefined ? {} : { text }), type: 'error' },
				}),
			)
		const submit = ($.model.coreId ?? onlyCore($.queries.cores)) as string | null
		return Message.match(message, {
			PickedCore: ({ coreId }) => $.evolve({ coreId }),
			AddedCore: () => $.evolve({ addedCore: true }),
			HidAddCore: () =>
				$.model.addedCore
					? $.model
					: $.evolve({ coreId: null, eula: null }).emit(CreateServerFromInstanceEvents.Hide()),
			ChangedWorld: ({ world }) => $.evolve({ world }),
			ClickedBack: () =>
				$.evolve({ coreId: null, eula: null }).emit(CreateServerFromInstanceEvents.Hide()),
			Hid: () =>
				$.evolve({ coreId: null, eula: null, addedCore: false }).emit(
					CreateServerFromInstanceEvents.Hide(),
				),
			ClickedSetup: () =>
				submit === null
					? $.model
					: $.run(
							CreateServerFromInstance.make({
								coreId: submit,
								instanceId: $.props.instanceId,
								instanceName: $.props.instanceName,
								world: $.model.world,
								acceptEula: $.model.eula !== null,
							}),
						),
			ClickedAcceptEula: () =>
				submit === null
					? $.model
					: $.run(
							CreateServerFromInstance.make({
								coreId: submit,
								instanceId: $.props.instanceId,
								instanceName: $.props.instanceName,
								world: $.model.world,
								acceptEula: true,
							}),
						),
			NeedsEula: ({ url }) => $.evolve({ eula: url }),
			Created: () => {
				const next = $.evolve({
					coreId: null,
					eula: null,
					addedCore: false,
					world: initialWorld,
				}).emit(CreateServerFromInstanceEvents.Hide())
				if (!$.props.shared) return next
				let notification: Parameters<Parameters<typeof notifyHomeAddressOnce>[0]>[0] | undefined
				notifyHomeAddressOnce((added) => {
					notification = added
				}, intl.formatMessage)
				return notification === undefined
					? next
					: next.send(Notifications, NotificationChange.Added({ notification }))
			},
			NotSetUp: () =>
				$.evolve({ coreId: null, eula: null, addedCore: false, world: initialWorld })
					.emit(CreateServerFromInstanceEvents.Hide())
					.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: intl.formatMessage(messages.uploadFailedTitle),
								text: intl.formatMessage(messages.uploadFailedText),
								type: 'error',
							},
						}),
					),
			Failed: ({ message }) =>
				notify(intl.formatMessage(messages.failedTitle), message).evolve({ eula: null }),
		})
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage
		const cores = AsyncResult.isSuccess(h.queries.cores) ? (h.queries.cores.value ?? []) : []
		const creating = h.isRunning(CreateServerFromInstance)
		const needsCore =
			h.props.open &&
			!model.addedCore &&
			cores.length === 0 &&
			AsyncResult.isSuccess(h.queries.cores)
		const choosing = h.props.open && cores.length > 1 && model.coreId === null
		const configuring = h.props.open && cores.length > 0 && !choosing
		const world = model.world
		const set = (patch: Partial<World>) => Message.ChangedWorld({ world: { ...world, ...patch } })
		const gamemodeLabel = {
			survival: messages.survival,
			creative: messages.creative,
			hardcore: messages.hardcore,
		} as const
		const difficultyLabel = {
			peaceful: messages.peaceful,
			easy: messages.easy,
			normal: messages.normal,
			hard: messages.hard,
		} as const
		const worldTypeLabel = {
			'minecraft:normal': messages.worldTypeDefault,
			'minecraft:flat': messages.worldTypeSuperflat,
			'minecraft:large_biomes': messages.worldTypeLargeBiomes,
			'minecraft:amplified': messages.worldTypeAmplified,
			'minecraft:single_biome_surface': messages.worldTypeSingleBiome,
		} as const
		const generatorLabel = {
			default: messages.generatorDefault,
			flat: messages.generatorFlat,
			custom: messages.generatorCustom,
		} as const
		const field = (label: string, ...content: ReadonlyArray<unknown>) =>
			h.div
				.class('flex flex-col gap-2')
				.children(h.span.class('font-semibold text-contrast').children(label), ...(content as []))
		return h.div.class('contents').children(
			AddCore(h, {
				key: 'add-core',
				props: { open: needsCore },
				onEmit: { Added: () => Message.AddedCore(), Hide: () => Message.HidAddCore() },
			}),
			NewModal(h, {
				key: 'choose-core',
				props: { open: choosing, header: t(messages.chooseCore), maxWidth: '460px', width: '100%' },
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex flex-col gap-2').children(
						cores.map((core) =>
							Button(h)
								.key(core.id)
								.class('w-full')
								.on('click', Message.PickedCore({ coreId: core.id }))
								.children(
									h.span
										.class('flex min-w-0 flex-col')
										.children(
											h.span.class('truncate').children(core.name),
											h.span
												.class('truncate text-sm font-normal text-secondary')
												.children(core.address),
										),
								),
						),
					),
				},
			}),
			NewModal(h, {
				key: 'setup',
				props: {
					open: configuring,
					maxWidth: '560px',
					width: '560px',
					scrollable: true,
					maxContentHeight: '72vh',
					disableClose: creating,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					title: h.span
						.class('text-lg font-bold text-contrast sm:text-xl')
						.children(t(messages.title)),
					body:
						model.eula !== null
							? h.div
									.key('eula')
									.class('flex flex-col gap-4')
									.children(
										h.p.class('m-0').children(t(messages.eula)),
										h.a
											.class('font-medium text-brand hover:underline')
											.attr('href', model.eula)
											.attr('target', '_blank')
											.attr('rel', 'noopener noreferrer')
											.children(t(messages.readEula)),
									)
							: h.div
									.key('world')
									.class('space-y-6')
									.children(
										field(
											t(messages.gamemode),
											SegmentedControl(h, {
												label: t(messages.gamemode),
												items: GAMEMODES.map((mode) => ({
													value: mode,
													label: t(gamemodeLabel[mode]),
												})),
												value: world.gamemode,
												onSelect: (gamemode) => set({ gamemode }),
											}),
										),
										world.gamemode !== 'hardcore' &&
											field(
												t(messages.difficulty),
												SegmentedControl(h, {
													label: t(messages.difficulty),
													items: DIFFICULTIES.map((value) => ({
														value,
														label: t(difficultyLabel[value]),
													})),
													value: world.difficulty,
													onSelect: (difficulty) => set({ difficulty }),
												}),
											),
										field(
											t(messages.worldType),
											Combobox(h, {
												key: 'world-type',
												class: 'w-full max-w-72',
												label: t(messages.worldType),
												value: world.worldType,
												options: WORLD_TYPES.map((type) => ({
													value: type,
													label: t(worldTypeLabel[type]),
												})),
												onSelect: (worldType) => set({ worldType }),
											}),
										),
										h.div.class('flex flex-col gap-2').children(
											h.span
												.class('font-semibold text-contrast')
												.children(
													t(messages.seed),
													' ',
													h.span.class('font-normal text-secondary').children(t(messages.optional)),
												),
											Input(h, {
												key: 'seed',
												value: world.seed,
												placeholder: t(messages.seedPlaceholder),
												onInput: (value) => set({ seed: String(value ?? '') }),
											}),
											h.span.class('text-sm text-secondary').children(t(messages.seedDescription)),
										),
										h.div.class('h-px w-full bg-surface-5'),
										Accordion(h, {
											key: 'additional',
											props: {
												overflowVisible: true,
												buttonClass: 'w-full bg-transparent m-0 p-0 border-none',
												hasTitle: true,
											},
											slots: {
												title: [
													SettingsIcon(h).class('size-4 shrink-0 text-primary'),
													h.span
														.class('text-lg font-semibold text-contrast')
														.children(t(messages.additional)),
												],
												body: h.div.class('flex flex-col gap-4 pt-4').children(
													h.div
														.class('flex w-full flex-row items-center justify-between gap-4')
														.children(
															h.div
																.class('flex flex-col gap-1')
																.children(
																	h.span
																		.class('font-semibold text-contrast')
																		.children(t(messages.structures)),
																	h.span
																		.class('text-sm text-secondary')
																		.children(t(messages.structuresDescription)),
																),
															Toggle(h, {
																key: 'structures',
																value: world.structures,
																label: t(messages.structures),
																onInput: (structures) => set({ structures }),
															}).class('shrink-0'),
														),
													field(
														t(messages.generator),
														Combobox(h, {
															key: 'generator',
															label: t(messages.generator),
															value: world.generator,
															options: GENERATORS.map((mode) => ({
																value: mode,
																label: t(generatorLabel[mode]),
															})),
															onSelect: (generator) => set({ generator }),
														}),
														world.generator === 'custom' &&
															Textarea(h, {
																value: world.generatorCustom,
																rows: 4,
																placeholder: t(messages.generatorJson),
																inputClass: 'font-mono',
																onInput: (generatorCustom) => set({ generatorCustom }),
															}),
														h.span
															.class('text-sm text-secondary')
															.children(t(messages.generatorDescription)),
													),
												),
											},
										}),
									),
					actions: h.div.class('flex flex-col justify-end gap-2 sm:flex-row').children(
						Button(h, { type: 'outlined', disabled: creating })
							.on('click', Message.ClickedBack())
							.children(LeftArrowIcon(h), t(commonMessages.backButton)),
						Button(h, {
							type: 'colored',
							color: 'brand',
							disabled: creating,
						})
							.on(
								'click',
								model.eula !== null ? Message.ClickedAcceptEula() : Message.ClickedSetup(),
							)
							.children(
								creating ? SpinnerIcon(h).class('animate-spin') : PlusIcon(h),
								model.eula !== null ? t(messages.acceptEula) : t(messages.setup),
							),
					),
				},
			}),
		)
	},
})

/** The account's only Core, when it has one: no need to ask which. */
const onlyCore = (
	cores: AsyncResult.AsyncResult<ReadonlyArray<{ readonly id: string }> | null, unknown>,
) =>
	AsyncResult.isSuccess(cores) && cores.value?.length === 1 ? (cores.value[0]?.id ?? null) : null

export const CreateServerFromInstanceView = CreateServerFromInstanceNoDeps.pipe(
	Component.provide(Layer.mergeAll(AccountCores.layer, CreateServerFromInstance.layer)),
)
