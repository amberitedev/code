import { AccountCores } from '@amberite/client-runtime/queries/cores'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { notifyHomeAddressOnce } from '@amberite/ui/utils/home-address-notice'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AddCore } from '../../servers/components/AddCore.ts'
import { NewServer } from '../../servers/components/NewServer.ts'

const messages = defineMessages({
	coresFailedTitle: {
		id: 'instance.linked-servers.create.cores-failed-title',
		defaultMessage: 'Could not load your Cores',
	},
	coresFailedText: {
		id: 'instance.linked-servers.create.cores-failed-text',
		defaultMessage: 'Check your connection, then try again.',
	},
})

const Message = UiSchema.TaggedEnum({
	Opened: {},
	AddedCore: {},
	HidAddCore: {},
	Created: {},
	Hid: {},
})

const CreateServerFromInstanceEvents = UiSchema.TaggedEnum({
	/** It closed, made or not. The parent sets `open` false. */
	Hide: {},
})

/**
 * Creates a server that follows an instance: the server setup at its last step, since the instance
 * already decides the game version, loader and content. An account with no Core adds one first.
 */
export const CreateServerFromInstanceView = Html.component({
	name: 'CreateServerFromInstance',
	props: Schema.Struct({
		open: Schema.Boolean,
		instanceId: Schema.String,
		instanceName: Schema.String,
		/** Shared instances tell the user once that players see their home address. */
		shared: Schema.Boolean,
	}),
	/** A Core was just added from here, so the setup goes on to its steps. */
	model: Schema.Struct({ addedCore: Schema.Boolean }),
	message: Message,
	events: CreateServerFromInstanceEvents,
	reads: { intl: I18n },
	queries: { cores: { query: AccountCores, args: () => ({}) } },
})
	.make({
		init: () => ({ addedCore: false }),
		subscriptions: ({ props, queries }) => [
			// Once per opening: losing the Cores later does not close a setup already being filled in.
			Subscription.make('open', props.open && !AsyncResult.isInitial(queries.cores), (open) =>
				open ? Stream.make(Message.Opened()) : Stream.empty,
			),
		],
		update: {
			Opened: ($) => {
				const opened = $.set({ addedCore: false })
				return AsyncResult.isFailure($.queries.cores)
					? opened
							.send(
								Notifications,
								NotificationChange.Added({
									notification: {
										type: 'error',
										title: $.reads.intl.formatMessage(messages.coresFailedTitle),
										text: $.reads.intl.formatMessage(messages.coresFailedText),
									},
								}),
							)
							.emit(CreateServerFromInstanceEvents.Hide())
					: opened
			},
			AddedCore: ($) => $.set({ addedCore: true }),
			HidAddCore: ($) =>
				$.model.addedCore ? $.model : $.emit(CreateServerFromInstanceEvents.Hide()),
			Created: ($) => {
				const closed = $.emit(CreateServerFromInstanceEvents.Hide())
				if (!$.props.shared) return closed
				let notification: Parameters<Parameters<typeof notifyHomeAddressOnce>[0]>[0] | undefined
				notifyHomeAddressOnce((added) => {
					notification = added
				}, $.reads.intl.formatMessage)
				return notification === undefined
					? closed
					: closed.send(Notifications, NotificationChange.Added({ notification }))
			},
			Hid: ($) => $.emit(CreateServerFromInstanceEvents.Hide()),
		},
		view: (h, model) => {
			const { open, instanceId, instanceName } = h.props
			const ready = AsyncResult.isSuccess(h.queries.cores)
			const cores = AsyncResult.getOrElse(h.queries.cores, () => null) ?? []
			return h.div.class('contents').children(
				AddCore(h, {
					key: 'add-core',
					props: { open: open && ready && cores.length === 0 && !model.addedCore },
					onEmit: { Added: () => Message.AddedCore(), Hide: () => Message.HidAddCore() },
				}),
				NewServer(h, {
					key: 'setup',
					props: {
						open,
						cores: cores.map(({ id, name, address }) => ({ id, name, address })),
						instance: { id: instanceId, name: instanceName },
					},
					onEmit: { Created: () => Message.Created(), Hide: () => Message.Hid() },
				}),
			)
		},
	})
	.pipe(Component.provide(AccountCores.layer))
