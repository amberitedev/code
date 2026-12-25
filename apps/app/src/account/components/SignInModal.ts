import { WatchMinecraftAccounts } from '@amberite/client-runtime/queries/desktop'
import { MinecraftSignInFailed, SignInFailed } from '@amberite/contracts/accounts'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import LogInIcon from '@modrinth/assets/icons/log-in.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { SignIn } from '../sign-in.ts'
import { signInFailedNotification } from '../sign-in-failure.ts'
import { MinecraftSignInErrorModal } from './MinecraftAccounts.ts'
import { minecraftHead } from './MinecraftHead.ts'

const messages = defineMessages({
	header: { id: 'modal.amberite-account-required.header', defaultMessage: 'Account required' },
	signingInHeader: {
		id: 'modal.amberite-account-required.signing-in-header',
		defaultMessage: 'Signing in',
	},
	signInHeading: {
		id: 'modal.amberite-account-required.sign-in-heading',
		defaultMessage: 'Sign in to an Amberite account',
	},
	description: {
		id: 'modal.amberite-account-required.description',
		defaultMessage:
			"You'll need to sign into your Amberite account before you can use this feature.",
	},
	signInButton: {
		id: 'modal.amberite-account-required.sign-in-button',
		defaultMessage: 'Sign in to Amberite',
	},
	addAccount: { id: 'minecraft-account.add-account', defaultMessage: 'Add account' },
	continueInWindowHeading: {
		id: 'modal.amberite-account-required.continue-in-window-heading',
		defaultMessage: 'Continue in the Microsoft window',
	},
	windowDescription: {
		id: 'modal.amberite-account-required.window-description',
		defaultMessage:
			'A new window opened to sign in. Complete the sign in there, then return to the app.',
	},
	waitingForWindow: {
		id: 'modal.amberite-account-required.waiting-for-window',
		defaultMessage: 'Waiting for confirmation...',
	},
	openWindowAgainButton: {
		id: 'modal.amberite-account-required.open-window-again-button',
		defaultMessage: 'Open window again',
	},
})

const ROW =
	'flex w-full cursor-pointer items-center gap-2 border-0 border-t border-solid border-surface-5 bg-surface-4 px-4 py-2 text-left text-base transition-colors first:rounded-t-2xl first:border-t-0 last:rounded-b-2xl hover:bg-surface-5 disabled:cursor-not-allowed disabled:opacity-50 aria-busy:opacity-100'

const Message = UiSchema.TaggedEnum({
	Picked: { minecraftId: Schema.NullOr(Schema.String) },
	SignedIn: {},
	Canceled: {},
	Failed: { failure: Schema.Union([SignInFailed, MinecraftSignInFailed]) },
	HidFailure: {},
	Hid: {},
	AfterHid: {},
})

export const SignInModalEvents = UiSchema.TaggedEnum({
	/** Closed without signing in. The parent sets `open` false. */
	Hide: {},
	/**
	 * The user signed in, maybe in Microsoft's window after closing this one. The parent sets `open`
	 * false and goes on with what needed the account.
	 */
	SignedIn: {},
})

/**
 * Signs in to Amberite with one of the launcher's Minecraft accounts or a new one. The parent owns
 * `open`. `required` says that what they were doing needs it.
 */
export const SignInModalNoDeps = Html.component({
	name: 'SignInModal',
	props: Schema.Struct({ open: Schema.Boolean, required: Schema.optional(Schema.Boolean) }),
	model: Schema.Struct({
		/** What it waits on, while it does: a launcher account, or Microsoft's window for null. */
		waiting: Schema.NullOr(Schema.Struct({ minecraftId: Schema.NullOr(Schema.String) })),
		failure: Schema.NullOr(MinecraftSignInFailed),
	}),
	message: Message,
	events: SignInModalEvents,
	reads: { intl: I18n },
	queries: { accounts: { query: WatchMinecraftAccounts, args: () => ({}) } },
}).make({
	init: () => ({ waiting: null, failure: null }),
	update: {
		Picked: ($, { minecraftId }) =>
			$.evolve({ waiting: () => ({ minecraftId }) }).run(
				SignIn.make({ minecraftId }).pipe(
					Command.match({
						onSuccess: (signedIn) => (signedIn ? Message.SignedIn() : Message.Canceled()),
						onFailure: (failure) => Message.Failed({ failure }),
					}),
				),
			),
		SignedIn: ($) =>
			$.evolve({ waiting: () => null, failure: () => null }).emit(SignInModalEvents.SignedIn()),
		Canceled: ($) => $.evolve({ waiting: () => null, failure: () => null }),
		Failed: ($, { failure }) => {
			const ended = $.evolve({ waiting: () => null })
			return failure._tag === 'MinecraftSignInFailed'
				? ended.evolve({ failure: () => failure })
				: ended.evolve({ failure: () => null }).send(
						Notifications,
						NotificationChange.Added({
							notification: signInFailedNotification($.reads.intl, failure),
						}),
					)
		},
		HidFailure: ($) => $.evolve({ failure: () => null }),
		Hid: ($) => $.evolve({ waiting: () => null }).emit(SignInModalEvents.Hide()),
		AfterHid: ($) => $.model,
	},
	view: (h, { waiting, failure }) => {
		const t = h.reads.intl.formatMessage
		const accounts = AsyncResult.isSuccess(h.queries.accounts)
			? [...h.queries.accounts.value].sort((a, b) => Number(b.active) - Number(a.active))
			: []
		const inWindow = waiting !== null && waiting.minecraftId === null
		const required = h.props.required === true
		const arrow = (busy: boolean) =>
			(busy ? SpinnerIcon : RightArrowIcon)(h)
				.class('ml-auto h-5 w-5 shrink-0 text-secondary')
				.attr('aria-hidden', 'true')
		const heading = (title: string, description: string | null) =>
			h.div
				.class('flex flex-col gap-2')
				.children(
					h.h2.class('m-0 text-xl font-semibold leading-7 text-contrast').children(title),
					description !== null &&
						h.p.class('m-0 text-base leading-6 text-primary').children(description),
				)
		const choices = h.div
			.key('choices')
			.class('flex w-full flex-col gap-6 p-6')
			.children(
				h.div
					.class('px-3')
					.children(heading(t(messages.signInHeading), required ? t(messages.description) : null)),
				h.div.class('flex flex-col gap-6').children(
					accounts.length === 0
						? Button(h, { type: 'colored', color: 'brand' })
								.key('sign-in')
								.class('w-full')
								.on('click', Message.Picked({ minecraftId: null }))
								.children(LogInIcon(h).attr('aria-hidden', 'true'), t(messages.signInButton))
						: h.div
								.key('accounts')
								.class(
									'flex w-full flex-col rounded-2xl border border-solid border-surface-5 bg-surface-4',
								)
								.children(
									accounts.map(({ id, name }) =>
										h.button
											.key(id)
											.attrs({
												type: 'button',
												'aria-busy': waiting?.minecraftId === id ? 'true' : undefined,
											})
											.disabled(waiting !== null)
											.class(ROW)
											.on('click', Message.Picked({ minecraftId: id }))
											.children(
												Avatar(h, {
													key: `head-${id}`,
													props: { src: minecraftHead(id), size: '32px' },
												}),
												h.span.class('min-w-0 truncate font-medium text-contrast').children(name),
												arrow(waiting?.minecraftId === id),
											),
									),
									h.button
										.key('add')
										.attr('type', 'button')
										.disabled(waiting !== null)
										.class(ROW)
										.on('click', Message.Picked({ minecraftId: null }))
										.children(
											h.span
												.class(
													'flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-5 text-secondary',
												)
												.children(PlusIcon(h).class('h-5 w-5').attr('aria-hidden', 'true')),
											h.span.class('font-medium text-contrast').children(t(messages.addAccount)),
											arrow(false),
										),
								),
				),
			)
		const microsoft = h.div
			.key('window')
			.class('flex w-full flex-col gap-6 p-6')
			.children(
				h.div.class('flex flex-col gap-2.5 px-3').children(
					heading(t(messages.continueInWindowHeading), t(messages.windowDescription)),
					h.div
						.attr('role', 'status')
						.class('flex items-center gap-1.5 text-primary')
						.children(
							SpinnerIcon(h).class('h-5 w-5 shrink-0').attr('aria-hidden', 'true'),
							h.span.class('text-base leading-6').children(t(messages.waitingForWindow)),
						),
				),
				h.div.class('flex flex-col gap-6').children(
					h.div.class('grid grid-cols-1 gap-2 sm:grid-cols-2').children(
						Button(h, { type: 'outlined' })
							.class('w-full')
							.on('click', Message.Hid())
							.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
						Button(h)
							.class('w-full')
							.on('click', Message.Picked({ minecraftId: null }))
							.children(
								RefreshCwIcon(h).attr('aria-hidden', 'true'),
								t(messages.openWindowAgainButton),
							),
					),
				),
			)
		return h.div.class('contents').children(
			NewModal(h, {
				props: {
					open: h.props.open,
					header: t(required && waiting === null ? messages.header : messages.signingInHeader),
					noPadding: true,
					maxWidth: '548px',
					width: '100%',
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.AfterHid() },
				slots: { body: inWindow ? microsoft : choices },
			}),
			MinecraftSignInErrorModal(h, {
				props: { failure, signingIn: waiting !== null },
				onEmit: {
					Hide: () => Message.HidFailure(),
					SignInAgain: () => Message.Picked({ minecraftId: null }),
				},
			}),
		)
	},
})

export const SignInModal = SignInModalNoDeps.pipe(
	Component.provide(Layer.mergeAll(WatchMinecraftAccounts.layer, SignIn.layer)),
)
