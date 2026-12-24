import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { engineAt, Where } from '@amberite/client-runtime/instances'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import type { Instance } from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../components/InstanceIcon.ts'
import { ActionFailed } from '../playing/commands.ts'
import { AppRoute } from '../routes.ts'

const messages = defineMessages({
	title: { id: 'app.instance.add-server.title', defaultMessage: 'Add server to instance' },
	compatibilityWarning: {
		id: 'app.instance.add-server.compatibility-warning',
		defaultMessage: 'This server may not be compatible with all instances.',
	},
	searchPlaceholder: {
		id: 'app.instance.add-server.search-placeholder',
		defaultMessage: 'Search for an instance',
	},
	adding: { id: 'app.instance.add-server.adding', defaultMessage: 'Adding...' },
	added: { id: 'app.instance.add-server.added', defaultMessage: 'Added' },
	add: { id: 'app.instance.add-server.add', defaultMessage: 'Add' },
	failed: { id: 'app.browse.add-server.failed', defaultMessage: 'Could not add {server}' },
})

/** A server project waiting for an instance to go into. */
export const ServerToAdd = Schema.Struct({
	projectId: Schema.String,
	name: Schema.String,
	address: Schema.String,
	contentKind: Schema.NullOr(Schema.String),
})
export type ServerToAdd = typeof ServerToAdd.Type

/** Puts a server project's server in an instance's server list, on this machine or a Core, as the old App did. */
export class AddServerToInstance extends Command.Service<AddServerToInstance>()(
	'browse/AddServerToInstance',
	{
		args: { where: Where, instanceId: Schema.String, ...ServerToAdd.fields },
		error: ActionFailed,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where, instanceId, name, address, projectId, contentKind }) =>
					Effect.scoped(
						Effect.flatMap(engineAt(where), (engine) =>
							engine.AddInstanceServer({
								instanceId,
								name,
								address,
								packStatus: 'prompt',
								projectId,
								contentKind,
							}),
						),
					).pipe(
						Effect.asVoid,
						Effect.mapError((error) => new ActionFailed({ reason: error.message })),
						Effect.provideContext(context),
					),
		),
	)
}

/** The ids of this machine's instances that have a server in their list, by its address. */
class InstancesWithServer extends Query.Service<InstancesWithServer>()(
	'browse/InstancesWithServer',
	{ args: { address: Schema.String }, success: Schema.Array(Schema.String), staleTime: 0 },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ address }) =>
					Effect.gen(function* () {
						const instances = yield* Stream.runHead(engine.WatchInstances())
						return yield* Effect.filter(
							Option.getOrElse(instances, () => []).map(({ id }) => id),
							(instanceId) =>
								Stream.runHead(engine.WatchInstanceWorlds({ instanceId })).pipe(
									Effect.map(
										Option.exists((worlds) =>
											worlds.some(({ kind }) => kind._tag === 'Server' && kind.address === address),
										),
									),
									Effect.orElseSucceed(() => false),
								),
							{ concurrency: 'unbounded' },
						)
					}).pipe(Effect.orElseSucceed(() => [])),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	Searched: { text: Schema.String },
	ClickedAdd: { instanceId: Schema.String },
	Finished: {
		server: ServerToAdd,
		instanceId: Schema.String,
		failure: Schema.NullOr(Schema.String),
	},
	Hid: {},
})

const AddServerToInstanceModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/** One server going into an instance, as the model lists them. */
const additionOf = ({ address }: ServerToAdd, instanceId: string) => `${address}/${instanceId}`

/** Asks which of this machine's instances a server goes into. Open while `adding` is set. */
export const AddServerToInstanceModalNoDeps = Html.component({
	name: 'AddServerToInstanceModal',
	props: Schema.Struct({ adding: Schema.NullOr(ServerToAdd) }),
	model: Schema.Struct({
		search: Schema.String,
		/** Started and finished here, by `additionOf`; they outlive the dialog. */
		adding: Schema.Array(Schema.String),
		added: Schema.Array(Schema.String),
	}),
	message: Message,
	events: AddServerToInstanceModalEvents,
	reads: { intl: I18n },
	queries: {
		instances: { query: LocalInstances, args: () => ({}) },
		having: {
			query: InstancesWithServer,
			args: ({ props: { adding } }) => (adding === null ? undefined : { address: adding.address }),
		},
	},
}).make({
	init: () => ({ search: '', adding: [], added: [] }),
	update: {
		Searched: ($, { text }) => $.evolve({ search: text }),
		ClickedAdd: ($, { instanceId }) => {
			const server = $.props.adding
			if (server === null) return $.model
			const finished = (failure: string | null) => Message.Finished({ server, instanceId, failure })
			return $.evolve({ adding: (all) => [...all, additionOf(server, instanceId)] }).run(
				AddServerToInstance.make({ where: { _tag: 'Local' }, instanceId, ...server }).pipe(
					Command.match({
						onSuccess: () => finished(null),
						onFailure: (error) => finished(error.reason),
					}),
				),
			)
		},
		Finished: ($, { server, instanceId, failure }) => {
			const addition = additionOf(server, instanceId)
			const done = $.evolve({ adding: (all) => all.filter((each) => each !== addition) })
			return failure === null
				? done.evolve({ added: (all) => [...all, addition] })
				: done.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.failed, { server: server.name }),
								text: failure,
								type: 'error',
							},
						}),
					)
		},
		Hid: ($) => $.evolve({ search: '' }).emit(AddServerToInstanceModalEvents.Closed()),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const server = h.props.adding
		const { instances, having } = h.queries
		const query = model.search.toLowerCase()
		// An instance shows once it is known whether it has the server, so none is added twice.
		const shown =
			AsyncResult.isSuccess(instances) && AsyncResult.isSuccess(having)
				? instances.value.filter(({ name }) => name.toLowerCase().includes(query))
				: []
		const row = (instance: Instance) => {
			const addition = server === null ? '' : additionOf(server, instance.id)
			const adding = model.adding.includes(addition)
			const added =
				model.added.includes(addition) ||
				(AsyncResult.isSuccess(having) && having.value.includes(instance.id))
			return h.div
				.key(instance.id)
				.class('flex w-full items-center justify-between gap-2')
				.children(
					ButtonLink(h, {
						type: 'quiet',
						href: AppRoute.InstanceContent.href({ params: { id: instance.id } }),
					})
						.class('min-w-0 !justify-start p-2 text-left')
						.on('click', Message.Hid())
						.children(
							InstanceIcon(h, {
								key: `icon:${instance.id}`,
								props: {
									instanceId: instance.id,
									name: instance.name,
									iconPath: instance.iconPath,
									size: '2rem',
									class: 'mr-2',
								},
							}),
							h.span.class('truncate').children(instance.name),
						),
					Button(h, { disabled: added || adding })
						.on('click', Message.ClickedAdd({ instanceId: instance.id }))
						.children(
							added
								? CheckIcon(h).attr('aria-hidden', 'true')
								: !adding && PlusIcon(h).attr('aria-hidden', 'true'),
							t(adding ? messages.adding : added ? messages.added : messages.add),
						),
				)
		}
		return NewModal(h, {
			props: { open: server !== null, header: t(messages.title) },
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex min-w-[350px] flex-col gap-4').children(
					Admonition(h, { type: 'warning', body: t(messages.compatibilityWarning) }).class(
						'shadow-none',
					),
					Input(h, {
						key: 'search',
						value: model.search,
						icon: SearchIcon,
						type: 'search',
						placeholder: t(messages.searchPlaceholder),
						autocomplete: 'off',
						onInput: (value) => Message.Searched({ text: String(value ?? '') }),
					}),
					h.div.class('max-h-[21rem] overflow-y-auto').children(shown.map(row)),
					h.div
						.class('flex justify-end')
						.children(
							Button(h).on('click', Message.Hid()).children(t(commonMessages.cancelButton)),
						),
				),
			},
		})
	},
})

export const AddServerToInstanceModal = AddServerToInstanceModalNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(LocalInstances.layer, InstancesWithServer.layer, AddServerToInstance.layer),
	),
)
