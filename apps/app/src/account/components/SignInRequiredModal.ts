import { Desktop } from '@amberite/client-runtime/desktop'
import { SignInFailed, SignInFlow } from '@amberite/contracts/accounts'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import LogInIcon from '@modrinth/assets/icons/log-in.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { signInFailedNotification } from '../sign-in-failure.ts'
import { SignIn } from './AccountButton.ts'

const messages = defineMessages({
	header: { id: 'modal.modrinth-account-required.header', defaultMessage: 'Account required' },
	signingInHeader: {
		id: 'modal.modrinth-account-required.signing-in-header',
		defaultMessage: 'Signing in',
	},
	signInHeading: {
		id: 'modal.modrinth-account-required.sign-in-heading',
		defaultMessage: 'Sign in to a Modrinth account',
	},
	description: {
		id: 'modal.modrinth-account-required.description',
		defaultMessage:
			"You'll need to sign into your Modrinth account before you can use this feature.",
	},
	createAccountButton: {
		id: 'modal.modrinth-account-required.create-account-button',
		defaultMessage: 'Create an account',
	},
	signInButton: {
		id: 'modal.modrinth-account-required.sign-in-button',
		defaultMessage: 'Sign in to Modrinth',
	},
	continueInBrowserHeading: {
		id: 'modal.modrinth-account-required.continue-in-browser-heading',
		defaultMessage: 'Continue in your browser',
	},
	browserDescription: {
		id: 'modal.modrinth-account-required.browser-description',
		defaultMessage:
			'A new tab opened to sign in. Complete the sign in there, then return to the app.',
	},
	waitingForBrowser: {
		id: 'modal.modrinth-account-required.waiting-for-browser',
		defaultMessage: 'Waiting for browser confirmation...',
	},
	openBrowserAgainButton: {
		id: 'modal.modrinth-account-required.open-browser-again-button',
		defaultMessage: 'Open browser again',
	},
	supportPrompt: {
		id: 'modal.modrinth-account-required.support-prompt',
		defaultMessage: 'Having trouble signing in? <support>Get support</support>',
	},
})

/** Stops waiting for the browser. The sign-in it waited on ends as canceled. */
export class CancelSignIn extends Command.Service<CancelSignIn>()('account/CancelSignIn', {}) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.CancelSignIn().pipe(Effect.orDie)),
	)
}

const Message = UiSchema.TaggedEnum({
	ClickedSignIn: { flow: SignInFlow },
	ClickedOpenAgain: {},
	Hid: {},
	SignedIn: {},
	Canceled: {},
	Failed: { failure: SignInFailed },
	Ignored: {},
})

export const SignInRequiredModalEvents = UiSchema.TaggedEnum({
	/** Closed without signing in. The parent sets `open` false. */
	Hide: {},
	/** The user signed in. The parent sets `open` false and goes on with what needed the account. */
	SignedIn: {},
})

const startSignIn = (flow: SignInFlow, addAccount = false) =>
	SignIn.make({ flow, addAccount }).pipe(
		Command.match({
			onSuccess: (signedIn) => (signedIn ? Message.SignedIn() : Message.Canceled()),
			onFailure: (failure) => Message.Failed({ failure }),
		}),
	)

/** Asks again, or with `started` keeps what it shows while it fades out. */
const ended = ({
	props,
	model,
}: {
	readonly props: { readonly started?: unknown }
	readonly model: { readonly flow: SignInFlow | null }
}) => (props.started === undefined ? { flow: null } : model)

const SUPPORT_LINK =
	'inline cursor-pointer border-0 bg-transparent p-0 text-base font-medium leading-6 text-blue hover:underline'

/**
 * Asks to sign into Modrinth before a feature that needs an account, then waits while the browser
 * signs in. The parent owns `open`. With `started` it skips asking: it opens the browser as it
 * mounts, and hides when that sign-in ends.
 */
export const SignInRequiredModalNoDeps = Html.component({
	name: 'SignInRequiredModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		started: Schema.optional(Schema.Struct({ addAccount: Schema.Boolean })),
	}),
	/** The flow the browser is on, while it is. */
	model: Schema.Struct({ flow: Schema.NullOr(SignInFlow) }),
	message: Message,
	events: SignInRequiredModalEvents,
	reads: { intl: I18n },
}).make({
	init: ($) => {
		const { open, started } = $.props
		return open && started !== undefined
			? $.set({ flow: 'signIn' as const }).run(startSignIn('signIn', started.addAccount))
			: { flow: null }
	},
	update: {
		ClickedSignIn: ($, { flow }) => $.evolve({ flow }).run(startSignIn(flow)),
		ClickedOpenAgain: ($) =>
			$.model.flow === null
				? $.model
				: $.run(startSignIn($.model.flow, $.props.started?.addAccount)),
		Hid: ($) => {
			const closed = $.set(ended($)).emit(SignInRequiredModalEvents.Hide())
			return $.model.flow === null ? closed : closed.run(CancelSignIn.make())
		},
		// It signed in only while the modal still waited on it.
		SignedIn: ($) =>
			$.model.flow === null ? $.model : $.set(ended($)).emit(SignInRequiredModalEvents.SignedIn()),
		// Another sign-in took over the browser, so this one asks again.
		Canceled: ($) =>
			$.set(ended($)).emit(
				...($.props.started === undefined ? [] : [SignInRequiredModalEvents.Hide()]),
			),
		Failed: ($, { failure }) =>
			$.set(ended($))
				.emit(...($.props.started === undefined ? [] : [SignInRequiredModalEvents.Hide()]))
				.send(
					Notifications,
					NotificationChange.Added({
						notification: signInFailedNotification($.reads.intl, failure),
					}),
				),
		Ignored: ($) => $.model,
	},
	view: (h, { flow }) => {
		const intl = h.reads.intl
		const heading = (title: string, text: string) =>
			h.div
				.class('flex flex-col gap-2')
				.children(
					h.h2.class('m-0 text-xl font-semibold leading-7 text-contrast').children(title),
					h.p.class('m-0 text-base leading-6 text-primary').children(text),
				)
		const support = h.p
			.class('m-0 text-center text-base font-medium leading-6 text-primary')
			.children(
				IntlFormatted(h, {
					intl,
					messageId: messages.supportPrompt,
					tags: {
						support: (chunks) =>
							h.a
								.attrs({ href: 'https://support.modrinth.com', target: '_blank', rel: 'noopener' })
								.class(SUPPORT_LINK)
								.children(chunks),
					},
				}),
			)
		const body =
			flow === null
				? h.div.class('flex w-full flex-col gap-6 p-6').children(
						h.div
							.class('px-3')
							.children(
								heading(
									intl.formatMessage(messages.signInHeading),
									intl.formatMessage(messages.description),
								),
							),
						h.div.class('grid grid-cols-1 gap-2 sm:grid-cols-2').children(
							Button(h)
								.class('w-full')
								.on('click', Message.ClickedSignIn({ flow: 'signUp' }))
								.children(UserPlusIcon(h), intl.formatMessage(messages.createAccountButton)),
							Button(h, { type: 'colored', color: 'brand' })
								.class('w-full')
								.on('click', Message.ClickedSignIn({ flow: 'signIn' }))
								.children(LogInIcon(h), intl.formatMessage(messages.signInButton)),
						),
						support,
					)
				: h.div
						.class('flex w-full flex-col gap-6 p-6')
						.children(
							h.div
								.class('flex flex-col gap-2.5 px-3')
								.children(
									heading(
										intl.formatMessage(messages.continueInBrowserHeading),
										intl.formatMessage(messages.browserDescription),
									),
									h.div
										.class('flex items-center gap-1.5 text-primary')
										.children(
											SpinnerIcon(h).class('size-5 shrink-0').attr('aria-hidden', 'true'),
											h.span
												.class('text-base leading-6')
												.children(intl.formatMessage(messages.waitingForBrowser)),
										),
								),
							h.div
								.class('grid grid-cols-1 gap-2 sm:grid-cols-2')
								.children(
									Button(h, { type: 'outlined' })
										.class('w-full')
										.on('click', Message.Hid())
										.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton)),
									Button(h)
										.class('w-full')
										.on('click', Message.ClickedOpenAgain())
										.children(
											RefreshCwIcon(h),
											intl.formatMessage(messages.openBrowserAgainButton),
										),
								),
							support,
						)
		return NewModal(h, {
			props: {
				open: h.props.open,
				header: intl.formatMessage(flow === null ? messages.header : messages.signingInHeader),
				noPadding: true,
				maxWidth: '548px',
				width: '100%',
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.Ignored() },
			slots: { body },
		})
	},
})

/** @public For the features that need an account, such as sharing and Cores. */
export const SignInRequiredModal = SignInRequiredModalNoDeps.pipe(
	Component.provide(Layer.mergeAll(SignIn.layer, CancelSignIn.layer)),
)
