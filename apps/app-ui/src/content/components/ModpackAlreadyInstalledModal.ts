import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/effect-ui/components/base/buttons/ButtonLink'
import { IntlFormatted } from '@amberite/effect-ui/components/base/IntlFormatted'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { commonMessages } from '@amberite/effect-ui/utils/common-messages'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'

const messages = defineMessages({
	header: {
		id: 'app.instance.modpack-already-installed.header',
		defaultMessage: 'Modpack already installed',
	},
	body: {
		id: 'app.instance.modpack-already-installed.body',
		defaultMessage:
			'This modpack is already installed in the <bold>{instanceName}</bold> instance. Are you sure you want to duplicate it?',
	},
	instance: { id: 'app.instance.modpack-already-installed.instance', defaultMessage: 'Instance' },
	create: { id: 'app.instance.modpack-already-installed.create', defaultMessage: 'Create' },
})

const Message = UiSchema.TaggedEnum({ ClickedCreate: {}, Closed: {} })

export const ModpackAlreadyInstalledModalEvents = UiSchema.TaggedEnum({
	/** Make another instance from the modpack anyway. */
	Duplicate: {},
	Closed: {},
})

/**
 * Asks before a modpack this machine already has becomes a second instance. Open while `found`
 * is set; the parent clears it on `Closed`.
 */
export const ModpackAlreadyInstalledModal = Html.component({
	name: 'ModpackAlreadyInstalledModal',
	props: Schema.Struct({
		found: Schema.NullOr(Schema.Struct({ instanceId: Schema.String, name: Schema.String })),
	}),
	model: Schema.Struct({}),
	message: Message,
	events: ModpackAlreadyInstalledModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({}),
	update: {
		ClickedCreate: ($) =>
			$.emit(ModpackAlreadyInstalledModalEvents.Duplicate()).emit(
				ModpackAlreadyInstalledModalEvents.Closed(),
			),
		Closed: ($) => $.emit(ModpackAlreadyInstalledModalEvents.Closed()),
	},
	view: (h) => {
		const intl = h.reads.intl
		const { found } = h.props
		return NewModal(h, {
			props: {
				open: found !== null,
				header: intl.formatMessage(messages.header),
				fade: 'warning',
				maxWidth: '500px',
			},
			onEmit: { Hide: () => Message.Closed(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-4').children(
					h.p.class('m-0 text-secondary').children(
						IntlFormatted(h, {
							intl,
							messageId: messages.body,
							values: { instanceName: found?.name ?? '' },
							tags: {
								bold: (chunks) => h.span.class('font-medium text-contrast').children(chunks),
							},
						}),
					),
					h.div.class('flex justify-end gap-2').children(
						Button(h, { type: 'outlined' })
							.on('click', Message.Closed())
							.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton)),
						found !== null &&
							ButtonLink(h, {
								href: AppRoute.InstanceContent.href({ params: { id: found.instanceId } }),
							})
								.on('click', Message.Closed())
								.children(intl.formatMessage(messages.instance), RightArrowIcon(h)),
						Button(h, { type: 'colored', color: 'orange' })
							.on('click', Message.ClickedCreate())
							.children(PlusIcon(h), intl.formatMessage(messages.create)),
					),
				),
			},
		})
	},
})
