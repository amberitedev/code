import { Button } from '@amberite/ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/ui/components/base/EmptyState'
import { IconSchema } from '@amberite/ui/icons/Icon'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import LogInIcon from '@modrinth/assets/icons/log-in.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { BrowserSignIn, StartedBrowserSignIn } from '../account/browser-sign-in.ts'

const Message = UiSchema.TaggedEnum({ ClickedSignIn: {} })

/** A settings tab's signed-out state: what it needs an account for, and a way to sign in. */
export const AccountRequired = Html.component({
	name: 'AccountRequired',
	props: Schema.Struct({
		icon: IconSchema,
		heading: Schema.String,
		description: Schema.String,
	}),
	model: Schema.Null,
	message: Message,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		ClickedSignIn: ($) => $.send(BrowserSignIn, StartedBrowserSignIn({ addAccount: false })),
	},
	view: (h) =>
		EmptyState(h, {
			icon: h.props.icon,
			heading: h.props.heading,
			description: h.props.description,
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
