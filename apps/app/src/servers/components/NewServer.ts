import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { FollowProblem, followProblemText } from '../../sharing/follow-servers.ts'
import { CreateServer, Creation, SetupPlan } from '../setUpServer.ts'
import { WorldChanges } from '../world.ts'
import { ChooseCore } from './setup/ChooseCore.ts'
import { browseForServer } from './ServerSetupModal.ts'
import { EulaModal } from './setup/EulaModal.ts'
import { ServerSetup } from './setup/ServerSetup.ts'

const messages = defineMessages({
	failedTitle: {
		id: 'instance.linked-servers.create.failed-title',
		defaultMessage: 'Could not create the server',
	},
	notSetUpTitle: {
		id: 'instance.linked-servers.create.upload-failed-title',
		defaultMessage: 'Server created, but not set up',
	},
	instanceNotSentText: {
		id: 'instance.linked-servers.create.upload-failed-text',
		defaultMessage:
			'The instance could not be sent to it. Push an update from the instance to try again.',
	},
	notSetUpText: {
		id: 'servers.new-server.content-failed',
		defaultMessage: 'Its content could not be installed. Set it up again from the server.',
	},
	name: { id: 'servers.new-server.default-name', defaultMessage: 'New server' },
})

/** Without a plan the server is made empty, for Browse to pick what goes on it. */
const Setup = Schema.Struct({ plan: Schema.NullOr(SetupPlan), world: WorldChanges })

const Message = UiSchema.TaggedEnum({
	Opened: {},
	PickedCore: { coreId: Schema.String },
	Finished: { setup: Setup },
	AcceptedEula: {},
	ClosedEula: {},
	Answered: { creation: Creation },
	Failed: { problem: FollowProblem },
	RequestedClose: {},
})

export const NewServerEvents = UiSchema.TaggedEnum({
	/** The server is on `coreId`. When setting it up failed, it is there and empty. */
	Created: { coreId: Schema.String, serverId: Schema.String },
	/** The user backed out. The parent sets `open` false. */
	Hide: {},
})

const serverName = (plan: SetupPlan, fallback: string) =>
	SetupPlan.match(plan, {
		Loader: () => fallback,
		Project: () => fallback,
		Modpack: ({ title }) => title,
		ModpackFile: ({ path }) =>
			path
				.split(/[\\/]/)
				.at(-1)
				?.replace(/\.mrpack$/i, '') ?? fallback,
		Instance: ({ name }) => name,
	})

/**
 * Makes a server on one of the account's Cores: which Core when there are several, the server's
 * setup, then Minecraft's EULA when the Core asks for it. The server is only made once the setup is
 * confirmed, or empty when the user goes to Browse, which installs onto a server. With `instance`,
 * it is made from that one, which leaves only its world to set.
 */
export const NewServer = Html.component({
	name: 'NewServer',
	props: Schema.Struct({
		open: Schema.Boolean,
		cores: Schema.Array(
			Schema.Struct({ id: Schema.String, name: Schema.String, address: Schema.String }),
		),
		instance: Schema.optional(Schema.Struct({ id: Schema.String, name: Schema.String })),
	}),
	model: Schema.Struct({
		coreId: Schema.NullOr(Schema.String),
		/** What to make, kept while the EULA is asked about. */
		setup: Schema.NullOr(Setup),
		eula: Schema.NullOr(Schema.String),
	}),
	message: Message,
	events: NewServerEvents,
	reads: { intl: I18n },
})
	.make({
		init: () => ({ coreId: null, setup: null, eula: null }),
		subscriptions: ({ props }) => [
			Subscription.make('open', props.open, (open) =>
				open ? Stream.make(Message.Opened()) : Stream.empty,
			),
		],
		update: ($, message) => {
			const { cores } = $.props
			const t = $.reads.intl.formatMessage
			const core = coreOf(cores, $.model.coreId)
			const toast = (title: string, text: string) =>
				NotificationChange.Added({ notification: { type: 'error', title, text } })
			const create = ({ plan, world }: typeof Setup.Type, acceptEula: boolean) =>
				core === undefined
					? $.model
					: $.evolve({ setup: { plan, world }, eula: null }).run(
							CreateServer.make({
								coreId: core.id,
								coreName: core.name,
								name: plan === null ? t(messages.name) : serverName(plan, t(messages.name)),
								acceptEula,
								plan,
								world,
							}).pipe(
								Command.match({
									onSuccess: (creation) => Message.Answered({ creation }),
									onFailure: ({ problem }) => Message.Failed({ problem }),
								}),
							),
						)
			return Message.match(message, {
				Opened: () => $.set({ coreId: null, setup: null, eula: null }),
				PickedCore: ({ coreId }) => $.evolve({ coreId }),
				Finished: ({ setup }) => create(setup, false),
				AcceptedEula: () => ($.model.setup === null ? $.model : create($.model.setup, true)),
				ClosedEula: () => $.evolve({ eula: null }),
				Answered: ({ creation }) =>
					Creation.match(creation, {
						NeedsEula: ({ url }) => $.evolve({ eula: url }),
						Created: ({ serverId }) =>
							$.model.setup?.plan === null
								? $.emit(NewServerEvents.Hide()).run(
										browseForServer(core?.id ?? '', serverId, 'onboarding'),
									)
								: $.emit(NewServerEvents.Created({ coreId: core?.id ?? '', serverId })),
						NotSetUp: ({ serverId }) =>
							$.send(
								Notifications,
								toast(
									t(messages.notSetUpTitle),
									t(
										$.model.setup?.plan?._tag === 'Instance'
											? messages.instanceNotSentText
											: messages.notSetUpText,
									),
								),
							).emit(NewServerEvents.Created({ coreId: core?.id ?? '', serverId })),
					}),
				Failed: ({ problem }) =>
					$.send(
						Notifications,
						toast(t(messages.failedTitle), followProblemText($.reads.intl, problem)),
					),
				RequestedClose: () => $.emit(NewServerEvents.Hide()),
			})
		},
		view: (h, model) => {
			const { open, cores, instance } = h.props
			const core = coreOf(cores, model.coreId)
			return h.div.class('contents').children(
				ChooseCore(h, {
					key: 'core',
					props: { open: open && core === undefined && cores.length > 0, cores },
					onEmit: {
						Picked: ({ coreId }) => Message.PickedCore({ coreId }),
						Closed: () => Message.RequestedClose(),
					},
				}),
				ServerSetup(h, {
					key: 'setup',
					props: {
						open: open && core !== undefined,
						reset: null,
						initial: null,
						instance: instance ?? null,
						running: h.isRunning(CreateServer),
					},
					onEmit: {
						Finished: ({ plan, world }) => Message.Finished({ setup: { plan, world } }),
						Browse: () => Message.Finished({ setup: { plan: null, world: {} } }),
						Closed: () => Message.RequestedClose(),
					},
				}),
				EulaModal(h, {
					key: 'eula',
					props: { url: open ? model.eula : null },
					onEmit: {
						Accepted: () => Message.AcceptedEula(),
						Closed: () => Message.ClosedEula(),
					},
				}),
			)
		},
	})
	.pipe(Component.provide(CreateServer.layer))

/** The Core picked, or the account's only one: no need to ask which. */
const coreOf = <C extends { readonly id: string }>(
	cores: ReadonlyArray<C>,
	coreId: string | null,
): C | undefined =>
	coreId === null
		? cores.length === 1
			? cores[0]
			: undefined
		: cores.find(({ id }) => id === coreId)
