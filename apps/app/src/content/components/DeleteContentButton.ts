import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import TrashExclamationIcon from '@modrinth/assets/icons/trash-exclamation.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html, HtmlSubscription } from 'effect/ui/html'

const Message = UiSchema.TaggedEnum({
	Entered: { shift: Schema.Boolean },
	Focused: {},
	Left: {},
	ChangedShift: { shift: Schema.Boolean },
	Clicked: { shift: Schema.Boolean },
})

const DeleteContentButtonEvents = UiSchema.TaggedEnum({
	/** `immediately` skips the question, as Shift was held. */
	Clicked: { immediately: Schema.Boolean },
})

/** A row's delete button, which says while Shift is held over it that it won't ask first. */
export const DeleteContentButton = Html.component({
	name: 'DeleteContentButton',
	props: Schema.Struct({
		disabled: Schema.Boolean,
		/** Why it is disabled, in place of its name. */
		refused: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({ hovered: Schema.Boolean, shift: Schema.Boolean }),
	message: Message,
	events: DeleteContentButtonEvents,
	reads: { intl: I18n },
	restore: false,
}).make({
	init: () => ({ hovered: false, shift: false }),
	update: {
		Entered: ($, { shift }) => $.set({ hovered: true, shift }),
		Focused: ($) => $.evolve({ hovered: true }),
		Left: ($) => $.set({ hovered: false, shift: false }),
		ChangedShift: ($, { shift }) => $.evolve({ shift }),
		Clicked: ($, { shift }) => $.emit(DeleteContentButtonEvents.Clicked({ immediately: shift })),
	},
	// Listens only while hovered, as a list has one of these per row.
	subscriptions: ({ model }) => [
		model.hovered &&
			HtmlSubscription.onDocument('keydown', ({ key }) =>
				key === 'Shift' ? Message.ChangedShift({ shift: true }) : undefined,
			),
		model.hovered &&
			HtmlSubscription.onDocument('keyup', ({ key }) =>
				key === 'Shift' ? Message.ChangedShift({ shift: false }) : undefined,
			),
	],
	view: (h, { hovered, shift }) => {
		const immediately = hovered && shift
		const label =
			h.props.refused ??
			h.reads.intl.formatMessage(
				immediately ? commonMessages.deleteImmediatelyLabel : commonMessages.deleteLabel,
			)
		const icon = 'absolute inset-0 size-5 transition-opacity duration-200'
		return Tooltip(h, {
			text: label,
			trigger: IconButton(h, { label, type: 'quiet', disabled: h.props.disabled })
				.on('pointerenter', ({ shift }) => Message.Entered({ shift }))
				.on('pointerleave', Message.Left())
				.on('focus', Message.Focused())
				.on('blur', Message.Left())
				.on('click', ({ shift }) => Message.Clicked({ shift }))
				.children(
					h.span
						.class('relative size-5')
						.children(
							TrashIcon(h).class(icon, 'text-secondary', immediately ? 'opacity-0' : 'opacity-100'),
							TrashExclamationIcon(h).class(
								icon,
								'text-red',
								immediately ? 'opacity-100' : 'opacity-0',
							),
						),
				),
		})
	},
})
