import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import { commonMessages } from '@amberite/effect-ui/utils/common-messages'
import { SignInFailed } from '@amberite/contracts/accounts'
import ThinkingRinthbot from '@modrinth/assets/branding/rinthbot/thinking.webp?url'
import LogInIcon from '@modrinth/assets/icons/log-in.svg?view'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SignIn } from '../account/components/AccountButton.ts'
import { signInFailedNotification } from '../account/sign-in-failure.ts'

const Message = UiSchema.TaggedEnum({
	ClickedSignIn: {},
	Failed: { failure: SignInFailed },
	Done: {},
})

/** A settings tab's signed-out state: what it needs an account for, and a way to sign in. */
const AccountRequiredNoDeps = Html.component({
	name: 'AccountRequired',
	props: Schema.Struct({ heading: Schema.String, description: Schema.String }),
	model: Schema.Null,
	message: Message,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		ClickedSignIn: ($) =>
			$.run(
				SignIn.make({ flow: 'signIn', addAccount: false }).pipe(
					Command.match({
						onSuccess: () => Message.Done(),
						onFailure: (failure) => Message.Failed({ failure }),
					}),
				),
			),
		Failed: ($, { failure }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: signInFailedNotification($.reads.intl, failure),
				}),
			),
		Done: ($) => $.model,
	},
	view: (h) =>
		EmptyState(h, {
			illustration: h.div
				.class('relative mb-4 h-[200px]')
				.children(
					h.img.attrs({ src: ThinkingRinthbot, alt: '' }).class('h-full w-auto object-contain'),
					h.div.class(
						'pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-surface-2 to-transparent',
					),
				),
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

export const AccountRequired = AccountRequiredNoDeps.pipe(Component.provide(SignIn.layer))
