import { Desktop } from '@amberite/client-runtime/desktop'
import {
	GetUsers,
	WatchAccount,
	WatchAccounts,
	WatchClientSettings,
} from '@amberite/client-runtime/queries/desktop'
import { SignInFailed, SignInFlow } from '@amberite/contracts/accounts'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages, commonSettingsMessages } from '@amberite/ui/utils/common-messages'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import LogInIcon from '@modrinth/assets/icons/log-in.svg?view'
import LogOutIcon from '@modrinth/assets/icons/log-out.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import ToggleRightIcon from '@modrinth/assets/icons/toggle-right.svg?view'
import UserPlusIcon from '@modrinth/assets/icons/user-plus.svg?view'
import UserIcon from '@modrinth/assets/icons/user.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../../routes.ts'
import { AddFriendModal } from '../../sharing/components/AddFriendModal.ts'
import { signInFailedNotification } from '../sign-in-failure.ts'

const messages = defineMessages({
	accountChangeFailed: {
		id: 'app.account.change-failed',
		defaultMessage: 'Could not change accounts',
	},
	modrinthAccount: { id: 'app.nav.modrinth-account', defaultMessage: 'Modrinth account' },
	viewProfile: { id: 'app.nav.view-profile', defaultMessage: 'View profile' },
	addFriend: { id: 'friends.action.add-friend', defaultMessage: 'Add a friend' },
	signIn: { id: 'app.nav.sign-in-to-modrinth-account', defaultMessage: 'Sign into Modrinth' },
	switchAccount: { id: 'app.nav.switch-account', defaultMessage: 'Switch account' },
	addAccount: { id: 'app.nav.add-account', defaultMessage: 'Add account' },
	removeAccount: { id: 'app.nav.remove-account', defaultMessage: 'Remove account' },
})

const Message = UiSchema.TaggedEnum({
	ClickedSignIn: { addAccount: Schema.Boolean },
	ClickedSwitch: { userId: Schema.String },
	ClickedRemove: { userId: Schema.String },
	ClickedSignOut: {},
	ClickedFeatureFlags: {},
	ClickedAddFriend: {},
	ClosedAddFriend: {},
	Failed: { detail: Schema.String },
	SignInFailed: { failure: SignInFailed },
	Done: {},
})

const AccountButtonEvents = UiSchema.TaggedEnum({
	/** Open the settings on the feature flags tab. */
	OpenFeatureFlags: {},
})

const failed = (error: { readonly message: string }) => Message.Failed({ detail: error.message })

const unknownFailure = (detail: string) => new SignInFailed({ reason: 'unknown', detail })

/**
 * Signs in through the browser and waits for it to come back, succeeding with whether it signed
 * in. Closing the browser tab leaves it waiting until the next sign-in, which cancels this one: a
 * cancel is no failure. Every other end fails, so a waiting view always stops waiting.
 */
export class SignIn extends Command.Service<SignIn>()('account/SignIn', {
	args: { flow: SignInFlow, addAccount: Schema.Boolean },
	success: Schema.Boolean,
	error: SignInFailed,
	mode: 'switch',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ flow, addAccount }) =>
					desktop.SignIn({ flow, addAccount }).pipe(
						Effect.as(true),
						Effect.catchTags({
							SignInCanceled: () => Effect.succeed(false),
							RpcClientError: (error) => Effect.fail(unknownFailure(error.message)),
						}),
						Effect.catchDefect((defect) => Effect.fail(unknownFailure(String(defect)))),
					),
		),
	)
}

class SwitchAccount extends Command.Service<SwitchAccount>()('account/SwitchAccount', {
	args: { userId: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ userId }) =>
					desktop.SwitchAccount({ userId }).pipe(
						Effect.as(Message.Done()),
						Effect.catch((error) => Effect.succeed(failed(error))),
					),
		),
	)
}

class RemoveAccount extends Command.Service<RemoveAccount>()('account/RemoveAccount', {
	args: { userId: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ userId }) =>
					desktop.RemoveAccount({ userId }).pipe(
						Effect.as(Message.Done()),
						Effect.catch((error) => Effect.succeed(failed(error))),
					),
		),
	)
}

export class SignOut extends Command.Service<SignOut>()('account/SignOut', { success: Message }) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.SignOut().pipe(
					Effect.as(Message.Done()),
					Effect.catch((error) => Effect.succeed(failed(error))),
				),
		),
	)
}

const ITEM =
	'flex w-full cursor-pointer items-center gap-2 rounded-lg border-none bg-transparent px-3 py-2 text-left text-sm font-semibold text-primary transition-colors hover:bg-button-bg hover:text-contrast [&>svg]:size-5 [&>svg]:shrink-0'

const KeptMessage = UiSchema.TaggedEnum({
	ClickedSwitch: { userId: Schema.String },
	ClickedRemove: { userId: Schema.String },
})

/**
 * The other accounts kept on this device, to switch to or remove. It asks for their names, so it
 * lives inside the menu, which mounts it only while open.
 */
export const KeptAccounts = Html.component({
	name: 'KeptAccounts',
	props: Schema.Struct({ ids: Schema.Array(Schema.String) }),
	model: Schema.Null,
	message: KeptMessage,
	events: UiSchema.TaggedEnum({
		Switch: { userId: Schema.String },
		Remove: { userId: Schema.String },
	}),
	reads: { intl: I18n },
	queries: { users: { query: GetUsers, args: ({ props }) => ({ ids: props.ids }) } },
}).make({
	init: () => null,
	update: {
		ClickedSwitch: ($, { userId }) => $.emit({ _tag: 'Switch', userId }),
		ClickedRemove: ($, { userId }) => $.emit({ _tag: 'Remove', userId }),
	},
	view: (h) => {
		const intl = h.reads.intl
		const users = AsyncResult.getOrElse(h.queries.users, () => [])
		return h.div.class('contents').children(
			h.props.ids.map((id) => {
				const user = users.find((each) => each.id === id)
				const name = user?.username ?? id
				return h.div
					.key(`account-${id}`)
					.class('flex items-center gap-1')
					.children(
						h.button
							.attr('type', 'button')
							.class(ITEM, 'min-w-0 flex-1')
							.on('click', KeptMessage.ClickedSwitch({ userId: id }))
							.children(
								Avatar(h, {
									key: `avatar-${id}`,
									props: { src: user?.avatarUrl ?? null, size: '1.25rem', circle: true },
								}),
								h.span.class('truncate').children(name),
							),
						Tooltip(h, {
							key: `remove-${id}`,
							text: intl.formatMessage(messages.removeAccount),
							side: 'right',
							trigger: h.button
								.attrs({
									type: 'button',
									'aria-label': `${intl.formatMessage(messages.removeAccount)} ${name}`,
								})
								.class(
									'flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border-none bg-transparent text-secondary hover:bg-button-bg hover:text-red',
								)
								.on('click', KeptMessage.ClickedRemove({ userId: id }))
								.children(XIcon(h).class('size-4')),
						}),
					)
			}),
		)
	},
})

/**
 * The account at the bottom of the nav rail: a sign-in button, or the signed-in account's avatar
 * with its menu, which views the profile, switches between the kept accounts and signs out.
 */
export const AccountMenu = Html.component({
	name: 'AccountMenu',
	props: Schema.Struct({
		signedIn: Schema.NullOr(Schema.String),
		saved: Schema.Array(Schema.String),
		developerMode: Schema.Boolean,
	}),
	model: Schema.Struct({ addingFriend: Schema.Boolean }),
	message: Message,
	events: AccountButtonEvents,
	reads: { intl: I18n },
	queries: {
		account: { query: WatchAccount, args: () => ({}) },
	},
}).make({
	init: () => ({ addingFriend: false }),
	update: {
		ClickedSignIn: ($, { addAccount }) =>
			$.run(
				SignIn.make({ flow: 'signIn', addAccount }).pipe(
					Command.match({
						onSuccess: () => Message.Done(),
						onFailure: (failure) => Message.SignInFailed({ failure }),
					}),
				),
			),
		ClickedSwitch: ($, { userId }) => $.run(SwitchAccount.make({ userId })),
		ClickedRemove: ($, { userId }) => $.run(RemoveAccount.make({ userId })),
		ClickedSignOut: ($) => $.run(SignOut.make()),
		ClickedFeatureFlags: ($) => $.emit(AccountButtonEvents.OpenFeatureFlags()),
		ClickedAddFriend: ($) => $.evolve({ addingFriend: true }),
		ClosedAddFriend: ($) => $.evolve({ addingFriend: false }),
		SignInFailed: ($, { failure }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: signInFailedNotification($.reads.intl, failure),
				}),
			),
		Failed: ($, { detail }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.accountChangeFailed),
						text: detail,
						type: 'error',
					},
				}),
			),
		Done: ($) => $.model,
	},
	view: (h, model) => {
		const { signedIn, saved, developerMode } = h.props
		const intl = h.reads.intl
		const account = AsyncResult.getOrElse(h.queries.account, () => null)
		const me =
			account?._tag === 'Known' && account.user.id === signedIn ? account.user : undefined
		const switcher = [
			h.p
				.key('switch-heading')
				.class(
					'm-0 flex items-center gap-2 px-3 pt-2 pb-1 text-xs font-bold text-secondary uppercase',
				)
				.children(
					ArrowLeftRightIcon(h).class('size-4'),
					intl.formatMessage(messages.switchAccount),
				),
			KeptAccounts(h, {
				key: 'kept',
				props: { ids: saved },
				onEmit: {
					Switch: ({ userId }) => Message.ClickedSwitch({ userId }),
					Remove: ({ userId }) => Message.ClickedRemove({ userId }),
				},
			}),
			h.button
				.key('add-account')
				.attr('type', 'button')
				.class(ITEM)
				.on('click', Message.ClickedSignIn({ addAccount: true }))
				.children(PlusIcon(h), intl.formatMessage(messages.addAccount)),
		]

		if (signedIn === null && saved.length === 0)
			return Tooltip(h, {
				text: intl.formatMessage(messages.signIn),
				side: 'right',
				trigger: h.button
					.attrs({ type: 'button', 'aria-label': intl.formatMessage(messages.signIn) })
					.class(
						'flex h-12 w-12 cursor-pointer items-center justify-center rounded border-none bg-transparent text-2xl transition-colors hover:bg-button-bg',
					)
					.on('click', Message.ClickedSignIn({ addAccount: false }))
					.children(LogInIcon(h).class('text-brand')),
			})

		const menu = FloatingMenu(h, {
			props: {
				side: 'right',
				align: 'end',
				closeOnClick: true,
				label: intl.formatMessage(signedIn === null ? messages.signIn : messages.modrinthAccount),
				class:
					'flex h-12 w-12 cursor-pointer items-center justify-center rounded border-none bg-transparent text-2xl transition-colors hover:bg-button-bg',
				panelClass: 'flex min-w-60 flex-col gap-0.5 p-2',
			},
			slots: {
				default:
					signedIn === null
						? LogInIcon(h).class('text-brand')
						: Avatar(h, {
								key: 'me',
								props: {
									src: me?.avatarUrl ?? null,
									size: '32px',
									circle: true,
									noShadow: true,
									pending: me === undefined && account?._tag !== 'Unreachable',
									class: 'pointer-events-none !size-8',
								},
							}),
				popper: h.div.class('contents').children(
					me !== undefined &&
						h.a
							.key('profile')
							.attr('href', AppRoute.User.href({ params: { user: me.username } }))
							.class(ITEM, 'no-underline')
							.children(UserIcon(h), intl.formatMessage(messages.viewProfile)),
					signedIn !== null &&
						h.button
							.key('add-friend')
							.attr('type', 'button')
							.class(ITEM)
							.on('click', Message.ClickedAddFriend())
							.children(UserPlusIcon(h), intl.formatMessage(messages.addFriend)),
					signedIn !== null &&
						developerMode &&
						h.button
							.key('flags')
							.attr('type', 'button')
							.class(ITEM)
							.on('click', Message.ClickedFeatureFlags())
							.children(
								ToggleRightIcon(h),
								intl.formatMessage(commonSettingsMessages.featureFlags),
							),
					signedIn !== null && h.div.key('divider').class('my-1 h-px bg-surface-5'),
					...switcher,
					signedIn !== null &&
						h.button
							.key('sign-out')
							.attr('type', 'button')
							.class(ITEM, 'text-red hover:text-red')
							.on('click', Message.ClickedSignOut())
							.children(LogOutIcon(h), intl.formatMessage(commonMessages.signOutButton)),
				),
			},
		})
		return h.div.class('contents').children(
			menu,
			AddFriendModal(h, {
				props: { open: model.addingFriend },
				onEmit: { Hide: () => Message.ClosedAddFriend() },
			}),
		)
	},
})

const ButtonMessage = UiSchema.TaggedEnum({ RequestedFeatureFlags: {} })

/** The nav rail's account button. It follows the accounts the desktop host keeps. */
export const AccountButton = Html.component({
	name: 'AccountButton',
	model: Schema.Null,
	message: ButtonMessage,
	events: AccountButtonEvents,
	queries: {
		accounts: { query: WatchAccounts, args: () => ({}) },
		settings: { query: WatchClientSettings, args: () => ({}) },
	},
})
	.make({
		init: () => null,
		update: {
			RequestedFeatureFlags: ($) => $.emit(AccountButtonEvents.OpenFeatureFlags()),
		},
		view: (h) => {
			const accounts = AsyncResult.isSuccess(h.queries.accounts)
				? h.queries.accounts.value
				: { signedIn: null, saved: [] }
			const signedIn = accounts.signedIn?.userId ?? null
			return AccountMenu(h, {
				props: {
					signedIn,
					saved: accounts.saved.filter((id) => id !== signedIn),
					developerMode:
						AsyncResult.isSuccess(h.queries.settings) && h.queries.settings.value.developerMode,
				},
				onEmit: { OpenFeatureFlags: () => ButtonMessage.RequestedFeatureFlags() },
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				WatchAccount.layer,
				WatchAccounts.layer,
				WatchClientSettings.layer,
				GetUsers.layer,
				SignIn.layer,
				SwitchAccount.layer,
				RemoveAccount.layer,
				SignOut.layer,
			),
		),
	)
