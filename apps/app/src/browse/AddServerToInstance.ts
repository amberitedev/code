import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { engineAt, Where } from '@amberite/client-runtime/instances'
import { LocalInstances } from '@amberite/client-runtime/queries/playing/LocalInstances'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { ActionFailed } from '../playing/commands.ts'

const messages = defineMessages({
	header: { id: 'app.browse.add-server.header', defaultMessage: 'Add {server} to an instance' },
	none: { id: 'app.browse.add-server.none', defaultMessage: 'You have no instances yet.' },
	add: { id: 'app.browse.add-server.add', defaultMessage: 'Add' },
	added: { id: 'app.browse.add-server.added', defaultMessage: 'Added {server}' },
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

const Message = UiSchema.TaggedEnum({
	ClickedAdd: { instanceId: Schema.String },
	Added: {},
	AddFailed: { reason: Schema.String },
	Hid: {},
})

const AddServerToInstanceModalEvents = UiSchema.TaggedEnum({
	Closed: {},
	Added: { projectId: Schema.String },
})

/** Asks which of this machine's instances a server goes into. Open while `adding` is set. */
export const AddServerToInstanceModal = Html.component({
	name: 'AddServerToInstanceModal',
	props: Schema.Struct({ adding: Schema.NullOr(ServerToAdd) }),
	model: Schema.Struct({ adding: Schema.NullOr(Schema.String) }),
	message: Message,
	events: AddServerToInstanceModalEvents,
	reads: { intl: I18n },
	queries: { instances: { query: LocalInstances, args: () => ({}) } },
})
	.make({
		init: () => ({ adding: null }),
		update: {
			ClickedAdd: ($, { instanceId }) => {
				const { adding } = $.props
				if (adding === null) return $.model
				return $.evolve({ adding: instanceId }).run(
					AddServerToInstance.make({ where: { _tag: 'Local' }, instanceId, ...adding }).pipe(
						Command.match({
							onSuccess: () => Message.Added(),
							onFailure: (error) => Message.AddFailed({ reason: error.reason }),
						}),
					),
				)
			},
			Added: ($) =>
				$.evolve({ adding: null })
					.send(
						Notifications,
						NotificationChange.Added({
							notification: {
								title: $.reads.intl.formatMessage(messages.added, {
									server: $.props.adding?.name ?? '',
								}),
								type: 'success',
							},
						}),
					)
					.emit(
						AddServerToInstanceModalEvents.Added({ projectId: $.props.adding?.projectId ?? '' }),
					)
					.emit(AddServerToInstanceModalEvents.Closed()),
			AddFailed: ($, { reason }) =>
				$.evolve({ adding: null }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.failed, {
								server: $.props.adding?.name ?? '',
							}),
							text: reason,
							type: 'error',
						},
					}),
				),
			Hid: ($) => $.emit(AddServerToInstanceModalEvents.Closed()),
		},
		view: (h, model) => {
			const intl = h.reads.intl
			const { adding } = h.props
			const instances = h.queries.instances
			return NewModal(h, {
				props: {
					open: adding !== null,
					header: intl.formatMessage(messages.header, { server: adding?.name ?? '' }),
					maxWidth: '560px',
					width: '560px',
					scrollable: true,
					disableClose: model.adding !== null,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex flex-col gap-2').children(
						AsyncResult.isSuccess(instances) &&
							(instances.value.length === 0
								? h.p.class('m-0 text-secondary').children(intl.formatMessage(messages.none))
								: instances.value.map((instance) =>
										h.div
											.key(instance.id)
											.class(
												'flex items-center justify-between gap-3 rounded-xl bg-surface-3 px-4 py-3',
											)
											.children(
												h.div
													.class('flex min-w-0 flex-col')
													.children(
														h.span
															.class('truncate font-semibold text-contrast')
															.children(instance.name),
														h.span
															.class('text-sm text-secondary')
															.children(`${instance.loader} ${instance.gameVersion}`),
													),
												Button(h, {
													type: 'colored',
													color: 'brand',
													disabled: model.adding !== null,
												})
													.on('click', Message.ClickedAdd({ instanceId: instance.id }))
													.children(PlusIcon(h), intl.formatMessage(messages.add)),
											),
									)),
					),
				},
			})
		},
	})
	.pipe(Component.provide(Layer.mergeAll(LocalInstances.layer, AddServerToInstance.layer)))
