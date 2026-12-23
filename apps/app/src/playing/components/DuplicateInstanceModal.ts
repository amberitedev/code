import { Instance } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'
import { DuplicateInstance } from '../commands.ts'
import { copyName } from '../instance.ts'

const messages = defineMessages({
	header: { id: 'app.instance.duplicate-modal.header', defaultMessage: 'Duplicate' },
	name: { id: 'app.instance.duplicate-modal.name.label', defaultMessage: 'Name' },
	duplicate: { id: 'app.instance.duplicate-modal.duplicate', defaultMessage: 'Duplicate' },
	duplicated: { id: 'app.instance.duplicated', defaultMessage: 'Copying {name}' },
})

const Message = UiSchema.TaggedEnum({
	TypedName: { name: Schema.String },
	ClickedDuplicate: {},
	Duplicated: {},
	Failed: { reason: Schema.String },
	RequestedHide: {},
})

const DuplicateInstanceModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/** Names the copy of an instance, then starts it. Give each opening its own key. */
export const DuplicateInstanceModalNoDeps = Html.component({
	name: 'DuplicateInstanceModal',
	props: Schema.Struct({ open: Schema.Boolean, instance: Instance }),
	model: Schema.Struct({ name: Schema.String }),
	message: Message,
	events: DuplicateInstanceModalEvents,
	reads: { intl: I18n },
}).make({
	init: ($) => ({ name: copyName($.props.instance.name) }),
	update: {
		TypedName: ($, { name }) => $.evolve({ name }),
		ClickedDuplicate: ($) =>
			$.run(
				DuplicateInstance.make({
					instanceId: $.props.instance.id,
					name: $.model.name.trim() || copyName($.props.instance.name),
				}).pipe(
					Command.match({
						onSuccess: () => Message.Duplicated(),
						onFailure: ({ reason }) => Message.Failed({ reason }),
					}),
				),
			),
		Duplicated: ($) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.duplicated, {
							name: $.props.instance.name,
						}),
						type: 'info',
						autoCloseMs: 4000,
					},
				}),
			).emit(DuplicateInstanceModalEvents.Closed()),
		Failed: ($, { reason }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: reason,
						type: 'error',
					},
				}),
			),
		RequestedHide: ($) => $.emit(DuplicateInstanceModalEvents.Closed()),
	},
	view: (h, { name }) => {
		const t = h.reads.intl.formatMessage
		const { open, instance } = h.props
		const starting = h.isRunning(DuplicateInstance)
		return NewModal(h, {
			props: {
				open,
				header: t(messages.header),
				width: '32rem',
				maxWidth: '32rem',
				hasActions: true,
			},
			onEmit: { Hide: () => Message.RequestedHide(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-6').children(
					h.div.class('size-[7.75rem] shrink-0').children(
						InstanceIcon(h, {
							props: {
								instanceId: instance.id,
								name: '',
								iconPath: instance.iconPath,
								size: '100%',
								noShadow: true,
							},
						}),
					),
					h.div.class('flex flex-col gap-2').children(
						h.label
							.attr('for', 'duplicate-instance-name')
							.class('font-semibold text-contrast')
							.children(t(messages.name)),
						Input(h, {
							id: 'duplicate-instance-name',
							value: name,
							placeholder: copyName(instance.name),
							maxlength: 80,
							autocomplete: 'off',
							onInput: (value) => Message.TypedName({ name: String(value ?? '') }),
						}),
					),
				),
				actions: h.div
					.class('flex justify-end gap-2')
					.children(
						Button(h, { type: 'outlined', disabled: starting })
							.on('click', Message.RequestedHide())
							.children(XIcon(h), t(commonMessages.cancelButton)),
						Button(h, { type: 'colored', color: 'brand', disabled: starting })
							.on('click', Message.ClickedDuplicate())
							.children(CopyIcon(h), t(messages.duplicate)),
					),
			},
		})
	},
})

export const DuplicateInstanceModal = DuplicateInstanceModalNoDeps.pipe(
	Component.provide(DuplicateInstance.layer),
)
