import { WatchMinecraftAccounts } from '@amberite/client-runtime/queries/desktop'
import { MinecraftSignInFailed, SignInFailed } from '@amberite/contracts/accounts'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import LogInIcon from '@modrinth/assets/icons/log-in.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AccountWindows, AskedAlsoYours } from '../windows.ts'
import { SignIn } from '../sign-in.ts'
import { signInFailedNotification } from '../sign-in-failure.ts'
import { MinecraftSignInErrorModal } from './MinecraftAccounts.ts'
import { minecraftName } from './MinecraftHead.ts'

const messages = defineMessages({
	header: { id: 'app.sign-in.header', defaultMessage: 'Sign in to Amberite' },
	required: {
		id: 'app.sign-in.required',
		defaultMessage: 'You need to sign in to Amberite before you can use this.',
	},
	description: {
		id: 'app.sign-in.description',
		defaultMessage:
			'Your Minecraft account is your Amberite account, so there is no password to remember.',
	},
	pick: { id: 'app.sign-in.pick', defaultMessage: 'Sign in with' },
	signIn: { id: 'app.sign-in.with-minecraft', defaultMessage: 'Sign in with Minecraft' },
	another: {
		id: 'app.sign-in.with-another',
		defaultMessage: 'Use another Minecraft account',
	},
	finishInWindow: {
		id: 'app.sign-in.finish-in-window',
		defaultMessage: 'Finish signing in in the Microsoft window.',
	},
})

const Message = UiSchema.TaggedEnum({
	Picked: { minecraftId: Schema.NullOr(Schema.String) },
	SignedIn: { minecraftId: Schema.String, created: Schema.Boolean },
	Canceled: {},
	Failed: { failure: Schema.Union([SignInFailed, MinecraftSignInFailed]) },
	HidFailure: {},
	Hid: {},
	AfterHid: {},
})

export const SignInModalEvents = UiSchema.TaggedEnum({
	/** Closed without signing in. The parent sets `open` false. */
	Hide: {},
	/** The user signed in. The parent sets `open` false and goes on with what needed the account. */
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
			$.evolve({ waiting: () => ({ minecraftId }), failure: null }).run(
				SignIn.make({ minecraftId }).pipe(
					Command.match({
						onSuccess: (signedIn) =>
							signedIn === null ? Message.Canceled() : Message.SignedIn(signedIn),
						onFailure: (failure) => Message.Failed({ failure }),
					}),
				),
			),
		SignedIn: ($, { minecraftId, created }) => {
			const asked = created ? $.send(AccountWindows, AskedAlsoYours({ minecraftId })) : $
			// Closed meanwhile, so nothing waits on it.
			return $.model.waiting === null
				? asked
				: asked.evolve({ waiting: () => null }).emit(SignInModalEvents.SignedIn())
		},
		Canceled: ($) => $.evolve({ waiting: () => null }),
		Failed: ($, { failure }) => {
			const ended = $.evolve({ waiting: () => null })
			return failure._tag === 'MinecraftSignInFailed'
				? ended.evolve({ failure: () => failure })
				: ended.send(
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
		const body = h.div.class('flex flex-col gap-4').children(
			h.p
				.class('m-0 leading-6 text-primary')
				.children(h.props.required === true && `${t(messages.required)} `, t(messages.description)),
			accounts.length > 0 &&
				h.div
					.key('accounts')
					.class('flex flex-col gap-2')
					.children(
						h.span.class('font-semibold text-contrast').children(t(messages.pick)),
						ScrollFade(h, {
							key: 'list',
							maxHeight: '20rem',
							content: h.ul.class('m-0 flex list-none flex-col gap-1.5 p-0').children(
								accounts.map((account) =>
									h.li.key(account.id).children(
										h.button
											.attrs({
												type: 'button',
												'aria-busy': waiting?.minecraftId === account.id ? 'true' : 'false',
											})
											.disabled(waiting !== null)
											.class(
												'button-base flex w-full cursor-pointer items-center gap-3 rounded-xl border border-solid border-surface-5 bg-button-bg px-3 py-2 text-left disabled:cursor-not-allowed',
												waiting !== null && waiting.minecraftId !== account.id && 'opacity-50',
											)
											.on('click', Message.Picked({ minecraftId: account.id }))
											.children(
												...minecraftName(h, account),
												ChevronRightIcon(h)
													.class('size-5 shrink-0 text-secondary')
													.attr('aria-hidden', 'true'),
											),
									),
								),
							),
						}),
					),
			Button(h, {
				...(accounts.length === 0 ? { type: 'colored', color: 'brand' } : {}),
				disabled: waiting !== null,
				loading: inWindow,
			})
				.class('w-full')
				.on('click', Message.Picked({ minecraftId: null }))
				.children(
					accounts.length === 0 ? LogInIcon(h) : PlusIcon(h),
					t(accounts.length === 0 ? messages.signIn : messages.another),
				),
			inWindow &&
				h.p
					.key('in-window')
					.attr('role', 'status')
					.class('m-0 text-center text-sm text-secondary')
					.children(t(messages.finishInWindow)),
		)
		return h.div.class('contents').children(
			NewModal(h, {
				props: {
					open: h.props.open,
					header: t(messages.header),
					maxWidth: '28rem',
					width: '100%',
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.AfterHid() },
				slots: { body },
			}),
			MinecraftSignInErrorModal(h, {
				props: { failure },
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
