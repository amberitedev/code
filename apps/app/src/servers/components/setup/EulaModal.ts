import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const messages = defineMessages({
	title: { id: 'servers.eula.title', defaultMessage: 'Minecraft EULA' },
	lead: {
		id: 'servers.eula.lead',
		defaultMessage: 'Agree to the EULA to create servers on this Core.',
	},
	read: { id: 'servers.eula.read', defaultMessage: 'Read the Minecraft EULA' },
	accept: { id: 'servers.eula.accept', defaultMessage: 'I agree to the EULA' },
})

const Message = UiSchema.TaggedEnum({ ClickedAccept: {}, RequestedClose: {} })

const EulaModalEvents = UiSchema.TaggedEnum({
	Accepted: {},
	/** The user backed out. The parent sets `url` null, after either event. */
	Closed: {},
})

/** Asks a Core's owner to accept Minecraft's EULA at `url`; open unless that is null. */
export const EulaModal = Html.component({
	name: 'EulaModal',
	props: Schema.Struct({ url: Schema.NullOr(Schema.String) }),
	model: Schema.Null,
	message: Message,
	events: EulaModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		ClickedAccept: ($) => $.emit(EulaModalEvents.Accepted()),
		RequestedClose: ($) => $.emit(EulaModalEvents.Closed()),
	},
	view: (h) => {
		const t = h.reads.intl.formatMessage
		const { url } = h.props
		return NewModal(h, {
			props: { open: url !== null, header: t(messages.title), maxWidth: '520px', hasActions: true },
			onEmit: { Hide: () => Message.RequestedClose(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-3').children(
					h.p.class('m-0').children(t(messages.lead)),
					h.a
						.class('flex w-fit items-center gap-1 text-link')
						.attr('href', url ?? undefined)
						.attr('target', '_blank')
						.attr('rel', 'noopener')
						.children(t(messages.read), ExternalIcon(h).class('size-4')),
				),
				actions: h.div
					.class('flex justify-end gap-2')
					.children(
						Button(h, { type: 'outlined' })
							.on('click', Message.RequestedClose())
							.children(XIcon(h), t(commonMessages.cancelButton)),
						Button(h, { type: 'colored', color: 'brand' })
							.on('click', Message.ClickedAccept())
							.children(CheckIcon(h), t(messages.accept)),
					),
			},
		})
	},
})
