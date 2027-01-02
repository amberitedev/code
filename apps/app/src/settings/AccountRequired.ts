import { Button } from '@amberite/ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { IconSchema } from '@amberite/ui/icons/Icon'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import LogInIcon from '@modrinth/assets/icons/log-in.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AccountWindows, OpenedSignIn } from '../account/windows.ts'

const messages = defineMessages({
	heading: {
		id: 'settings.account-required.title',
		defaultMessage: 'Amberite account required',
	},
})

const Message = UiSchema.TaggedEnum({ ClickedSignIn: {} })

/** A page or settings tab while signed out: what it needs an account for, and a way to sign in. */
export const AccountRequired = Html.component({
	name: 'AccountRequired',
	props: Schema.Struct({
		icon: IconSchema,
		description: Schema.String,
		hidePattern: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Null,
	message: Message,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		ClickedSignIn: ($) => $.send(AccountWindows, OpenedSignIn({ required: false })),
	},
	view: (h) =>
		EmptyState(h, {
			icon: h.props.icon,
			heading: h.reads.intl.formatMessage(messages.heading),
			description: h.props.description,
			hidePattern: h.props.hidePattern ?? false,
			actions: [
				Button(h, { type: 'colored', color: 'brand', size: 'xl', nativeType: 'button' })
					.on('click', Message.ClickedSignIn())
					.children(
						LogInIcon(h).attr('aria-hidden', 'true'),
						` ${h.reads.intl.formatMessage(commonMessages.signInButton)}`,
					),
			],
		}),
})
