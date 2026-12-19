import CheckCircleIcon from '@modrinth/assets/icons/check-circle.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { defineMessages } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { Button } from '../base/buttons/Button.ts'
import { Checkbox } from '../base/Checkbox.ts'
import { NewModal } from './NewModal.ts'

const messages = defineMessages({
	title: {
		id: 'search.photosensitivity-warning-modal.title',
		defaultMessage: 'Results are not guaranteed to be safe',
	},
	body1: {
		id: 'search.photosensitivity-warning-modal.body.1',
		defaultMessage:
			'We cannot guarantee that all content on Modrinth has been labeled appropriately.',
	},
	body2: {
		id: 'search.photosensitivity-warning-modal.body.2',
		defaultMessage:
			'Content labels for photosensitivity triggers are self-assigned by the creators who upload their content to Modrinth. These projects have not gone through any safety testing.',
	},
	body3: {
		id: 'search.photosensitivity-warning-modal.body.3',
		defaultMessage: 'Using any content on Modrinth is at your own risk. Please stay safe! 💚',
	},
	dontShowAgain: {
		id: 'search.photosensitivity-warning-modal.dont-show-again',
		defaultMessage: "Don't show this again",
	},
})

const Message = UiSchema.TaggedEnum({
	Toggled: { value: Schema.Boolean },
	Acknowledged: {},
	Hid: {},
	AfterHid: {},
})

export const PhotosensitivityWarningModalEvents = UiSchema.TaggedEnum({
	/** It started to close; the parent sets `open` false. */
	Hide: {},
	/** It closed, with the box's value when it started to. */
	Dismiss: { dontShowAgain: Schema.Boolean },
})

/** Warns that photosensitivity labels are self-assigned before showing such results. */
export const PhotosensitivityWarningModal = Html.component({
	name: 'PhotosensitivityWarningModal',
	props: Schema.Struct({ open: Schema.Boolean }),
	model: Schema.Struct({ dontShowAgain: Schema.Boolean, pending: Schema.Boolean }),
	message: Message,
	events: PhotosensitivityWarningModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ dontShowAgain: false, pending: false }),
	update: ($, message) =>
		Message.match(message, {
			Toggled: ({ value }) => $.evolve({ dontShowAgain: value }),
			Acknowledged: () =>
				$.evolve({ pending: $.model.dontShowAgain }).emit(
					PhotosensitivityWarningModalEvents.Hide(),
				),
			Hid: () =>
				$.evolve({ pending: $.model.dontShowAgain }).emit(
					PhotosensitivityWarningModalEvents.Hide(),
				),
			AfterHid: () =>
				$.evolve({ dontShowAgain: false, pending: false }).emit(
					PhotosensitivityWarningModalEvents.Dismiss({ dontShowAgain: $.model.pending }),
				),
		}),
	view: (h, model) => {
		const { formatMessage } = h.reads.intl
		const paragraph = (text: string) => h.p.class('mt-0 mb-4 leading-normal').children(text)
		return NewModal(h, {
			props: {
				open: h.props.open,
				header: formatMessage(messages.title),
				closable: false,
				fade: 'warning',
				maxWidth: '544px',
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.AfterHid() },
			slots: {
				body: h.div.class('flex flex-col').children(
					paragraph(formatMessage(messages.body1)),
					paragraph(formatMessage(messages.body2)),
					paragraph(formatMessage(messages.body3)),
					h.div.class('flex justify-between items-center').children(
						Checkbox(h, {
							value: model.dontShowAgain,
							onInput: (value) => Message.Toggled({ value }),
							label: formatMessage(messages.dontShowAgain),
						}),
						Button(h, { type: 'colored', color: 'brand', nativeType: 'button' })
							.on('click', Message.Acknowledged())
							.children(
								CheckCircleIcon(h).class('size-4'),
								` ${formatMessage(commonMessages.iUnderstandButton)} `,
							),
					),
				),
			},
		})
	},
})
