import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { defineMessages } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'
import { Admonition } from '../base/Admonition.ts'
import { Button } from '../base/buttons/Button.ts'
import { NewModal } from './NewModal.ts'

const messages = defineMessages({
	title: { id: 'ui.confirm-leave-modal.title', defaultMessage: 'Leave page?' },
	header: { id: 'ui.confirm-leave-modal.header', defaultMessage: 'You have unsaved changes' },
	body: {
		id: 'ui.confirm-leave-modal.body',
		defaultMessage: 'You have unsaved changes that will be lost if you leave this page.',
	},
	stay: { id: 'ui.confirm-leave-modal.stay', defaultMessage: 'Stay on page' },
	leave: { id: 'ui.confirm-leave-modal.leave', defaultMessage: 'Leave page' },
})

const Message = UiSchema.TaggedEnum({ ClickedStay: {}, ClickedLeave: {}, Hid: {} })

export const ConfirmLeaveModalEvents = UiSchema.TaggedEnum({
	/** The old `prompt()` answer: true to leave. The parent sets `open` false on it. */
	Answered: { leave: Schema.Boolean },
})

/** Asks whether to leave a page with unsaved changes. Strings replace the default messages. */
export const ConfirmLeaveModal = Html.component({
	name: 'ConfirmLeaveModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		title: Schema.optional(Schema.String),
		header: Schema.optional(Schema.String),
		body: Schema.optional(Schema.String),
		stayLabel: Schema.optional(Schema.String),
		leaveLabel: Schema.optional(Schema.String),
		admonitionType: Schema.optional(Schema.Literals(['warning', 'critical', 'info'])),
	}),
	model: Schema.Struct({}),
	message: Message,
	events: ConfirmLeaveModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({}),
	update: ($, message) =>
		Message.match(message, {
			ClickedStay: () => $.emit(ConfirmLeaveModalEvents.Answered({ leave: false })),
			ClickedLeave: () => $.emit(ConfirmLeaveModalEvents.Answered({ leave: true })),
			Hid: () => $.emit(ConfirmLeaveModalEvents.Answered({ leave: false })),
		}),
	view: (h) => {
		const { formatMessage } = h.reads.intl
		const { open, admonitionType = 'critical' } = h.props
		return NewModal(h, {
			props: {
				open,
				header: h.props.title ?? formatMessage(messages.title),
				fade: 'warning',
				maxWidth: '500px',
				hasActions: true,
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-6').children(
					Admonition(h, {
						type: admonitionType,
						header: h.props.header ?? formatMessage(messages.header),
						children: [` ${h.props.body ?? formatMessage(messages.body)} `],
					}).class('shadow-none'),
				),
				actions: h.div.class('flex justify-end gap-2').children(
					Button(h, { type: 'outlined' })
						.on('click', Message.ClickedStay())
						.children(XIcon(h), ` ${h.props.stayLabel ?? formatMessage(messages.stay)} `),
					Button(h, { type: 'colored', color: 'red' })
						.on('click', Message.ClickedLeave())
						.children(
							RightArrowIcon(h),
							` ${h.props.leaveLabel ?? formatMessage(messages.leave)} `,
						),
				),
			},
		})
	},
})
