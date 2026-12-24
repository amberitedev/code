import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const messages = defineMessages({
	title: { id: 'instance.linked-servers.choose-core', defaultMessage: 'Choose a Core' },
})

const Message = UiSchema.TaggedEnum({
	ClickedCore: { coreId: Schema.String },
	RequestedClose: {},
})

const ChooseCoreEvents = UiSchema.TaggedEnum({
	Picked: { coreId: Schema.String },
	/** The user backed out. */
	Closed: {},
})

/** Asks which Core a new server goes on. */
export const ChooseCore = Html.component({
	name: 'ChooseCore',
	props: Schema.Struct({
		open: Schema.Boolean,
		cores: Schema.Array(
			Schema.Struct({ id: Schema.String, name: Schema.String, address: Schema.String }),
		),
	}),
	model: Schema.Null,
	message: Message,
	events: ChooseCoreEvents,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		ClickedCore: ($, { coreId }) => $.emit(ChooseCoreEvents.Picked({ coreId })),
		RequestedClose: ($) => $.emit(ChooseCoreEvents.Closed()),
	},
	view: (h) =>
		NewModal(h, {
			props: {
				open: h.props.open,
				header: h.reads.intl.formatMessage(messages.title),
				maxWidth: '460px',
				width: '100%',
			},
			onEmit: { Hide: () => Message.RequestedClose(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-2').children(
					h.props.cores.map(({ id, name, address }) =>
						Button(h)
							.key(id)
							.class('w-full')
							.on('click', Message.ClickedCore({ coreId: id }))
							.children(
								h.span
									.class('flex min-w-0 flex-col')
									.children(
										h.span.class('truncate').children(name),
										h.span.class('truncate text-sm font-normal text-secondary').children(address),
									),
							),
					),
				),
			},
		}),
})
