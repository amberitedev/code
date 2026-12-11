import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { Schema } from 'effect'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import MarkdownIt from 'markdown-it'

import { InnerHtml } from '../../directives/html.ts'
import type { Icon } from '../../icons/Icon.ts'
import { Button } from '../base/buttons/Button.ts'
import { Input } from '../base/inputs/Input.ts'
import { NewModal } from './NewModal.ts'

// PORT: @modrinth/utils `renderString` also allowed sanitized raw HTML; this escapes it.
const markdown = new MarkdownIt('default', { html: false, linkify: true, breaks: false })

const IconSchema = Schema.declare((input: unknown): input is Icon => typeof input === 'function')

const Message = UiSchema.TaggedEnum({
	Typed: { value: Schema.String },
	ClickedCancel: {},
	ClickedProceed: {},
	Hid: {},
	AfterHid: {},
})

export const ConfirmModalEvents = UiSchema.TaggedEnum({
	/** The user confirmed. The parent closes it by setting `open` false. */
	Proceed: {},
	/** It closed: cancelled, dismissed or confirmed. */
	Hide: {},
	AfterHide: {},
})

/**
 * Asks the user to confirm an action, optionally by typing `confirmationText`. The parent owns
 * `open` and sets it false on `Hide`.
 */
export const ConfirmModal = Html.component({
	name: 'ConfirmModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		title: Schema.String,
		description: Schema.optional(Schema.String),
		confirmationText: Schema.optional(Schema.String),
		hasToType: Schema.optional(Schema.Boolean),
		proceedIcon: Schema.optional(IconSchema),
		proceedLabel: Schema.optional(Schema.String),
		noblur: Schema.optional(Schema.Boolean),
		danger: Schema.optional(Schema.Boolean),
		markdown: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({ typed: Schema.String }),
	message: Message,
	events: ConfirmModalEvents,
	slots: ['default'],
}).make({
	init: () => ({ typed: '' }),
	update: ($, message) =>
		Message.match(message, {
			Typed: ({ value }) => $.evolve({ typed: value }),
			ClickedCancel: () => $.emit(ConfirmModalEvents.Hide()),
			ClickedProceed: () =>
				$.evolve({ typed: '' }).emit(ConfirmModalEvents.Proceed()).emit(ConfirmModalEvents.Hide()),
			Hid: () => $.emit(ConfirmModalEvents.Hide()),
			AfterHid: () => $.emit(ConfirmModalEvents.AfterHide()),
		}),
	view: (h, model) => {
		const {
			open,
			title,
			description,
			confirmationText = '',
			hasToType = false,
			proceedIcon = TrashIcon,
			proceedLabel = 'Proceed',
			noblur = false,
			danger = true,
		} = h.props
		const disabled = hasToType && model.typed.toLowerCase() !== confirmationText.toLowerCase()
		return NewModal(h, {
			props: { open, header: title, noblur, danger, maxWidth: '800px' },
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.AfterHid() },
			slots: {
				body: h.div.class('flex flex-col gap-4').children(
					description !== undefined &&
						description !== '' &&
						(h.props.markdown !== false
							? h.div
									.key('markdown')
									.class('markdown-body max-w-[35rem]')
									.onMount(InnerHtml({ html: markdown.render(description) }))
							: h.p.key('plain').class('max-w-[35rem] m-0').children(description)),
					h.slots.default,
					hasToType &&
						h.label
							.attr('for', 'confirmation')
							.children(
								h.span.children(
									' To confirm you want to proceed, type ',
									h.span.class('font-semibold text-contrast').children(confirmationText),
									' below: ',
								),
							),
					hasToType &&
						Input(h, {
							id: 'confirmation',
							value: model.typed,
							onInput: (value) => Message.Typed({ value: String(value ?? '') }),
							placeholder: 'Type here...',
							wrapperClass: 'max-w-[20rem]',
						}),
					h.div
						.class('flex gap-2 justify-end')
						.children(
							Button(h)
								.on('click', Message.ClickedCancel())
								.children(XIcon(h), ' Cancel '),
							Button(h, { type: 'colored', color: danger ? 'red' : 'brand', disabled })
								.on('click', Message.ClickedProceed())
								.children(proceedIcon(h), ` ${proceedLabel} `),
						),
				),
			},
		})
	},
})
