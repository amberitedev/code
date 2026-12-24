import { Desktop } from '@amberite/client-runtime/desktop'
import {
	GetUsers,
	WatchAccount,
	WatchAccounts,
	WatchClientSettings,
} from '@amberite/client-runtime/queries/desktop'
import { SignInFailed, SignInFlow } from '@amberite/contracts/accounts'
import type { User } from '@amberite/contracts/backend'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { ActionMenu, type ActionMenuOption } from '@amberite/ui/components/floating/ActionMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages, commonSettingsMessages } from '@amberite/ui/utils/common-messages'
import ArrowLeftRightIcon from '@modrinth/assets/icons/arrow-left-right.svg?view'
import LogInIcon from '@modrinth/assets/icons/log-in.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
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
import { BrowserSignIn, StartedBrowserSignIn } from '../browser-sign-in.ts'

const messages = defineMessages({
	accountChangeFailed: {
		id: 'app.account.change-failed',
		defaultMessage: 'Could not change accounts',
	},
	modrinthAccount: { id: 'app.nav.modrinth-account', defaultMessage: 'Modrinth account' },
	viewProfile: { id: 'app.nav.view-profile', defaultMessage: 'View profile' },
	addFriend: { id: 'friends.action.add-friend', defaultMessage: 'Add a friend' },
	signIn: { id: 'app.nav.sign-in-to-modrinth-account', defaultMessage: 'Sign into Modrinth' },
	loadingProfile: { id: 'app.nav.loading-profile', defaultMessage: 'Loading profile' },
	switchAccount: { id: 'button.switch-account', defaultMessage: 'Switch account' },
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
	ToggledMenu: { open: Schema.Boolean },
	ToggledSwitcher: { open: Schema.Boolean },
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

export class SwitchAccount extends Command.Service<SwitchAccount>()('account/SwitchAccount', {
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

export class RemoveAccount extends Command.Service<RemoveAccount>()('account/RemoveAccount', {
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

const RAIL_BUTTON =
	'flex h-12 w-12 cursor-pointer items-center justify-center rounded border-none bg-transparent text-2xl transition-colors hover:bg-button-bg'

const userOf = (users: ReadonlyArray<User>, id: string) => users.find((user) => user.id === id)

/**
 * The account at the bottom of the nav rail: a sign-in button, or the signed-in account's avatar
 * with its menu, which views the profile, switches between the kept accounts and signs out.
 * `saved` holds every kept account, the signed-in one too. Null while they load.
 */
export const AccountMenu = Html.component({
	name: 'AccountMenu',
	props: Schema.Struct({
		signedIn: Schema.NullOr(Schema.String),
		saved: Schema.NullOr(Schema.Array(Schema.String)),
		developerMode: Schema.Boolean,
	}),
	model: Schema.Struct({
		addingFriend: Schema.Boolean,
		menu: Schema.Boolean,
		/** The "Switch account" submenu. */
		switcher: Schema.Boolean,
	}),
	message: Message,
	events: AccountButtonEvents,
	reads: { intl: I18n },
	queries: {
		account: { query: WatchAccount, args: () => ({}) },
		// Only the menu names the kept accounts, so nothing asks for them until it opens.
		users: {
			query: GetUsers,
			args: ({ props, model }) =>
				model.menu && props.saved !== null ? { ids: props.saved } : undefined,
		},
	},
}).make({
	init: () => ({ addingFriend: false, menu: false, switcher: false }),
	update: {
		ClickedSignIn: ($, { addAccount }) =>
			$.send(BrowserSignIn, StartedBrowserSignIn({ addAccount })),
		ToggledMenu: ($, { open }) => $.evolve({ menu: open, switcher: false }),
		ToggledSwitcher: ($, { open }) => $.evolve({ switcher: open }),
		ClickedSwitch: ($, { userId }) =>
			userId === $.props.signedIn ? $.model : $.run(SwitchAccount.make({ userId })),
		ClickedRemove: ($, { userId }) => $.run(RemoveAccount.make({ userId })),
		ClickedSignOut: ($) => $.run(SignOut.make()),
		ClickedFeatureFlags: ($) => $.emit(AccountButtonEvents.OpenFeatureFlags()),
		ClickedAddFriend: ($) => $.evolve({ addingFriend: true }),
		ClosedAddFriend: ($) => $.evolve({ addingFriend: false }),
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
		const railButton = (label: string) =>
			h.button.attrs({ type: 'button', 'aria-label': label }).class(RAIL_BUTTON)
		if (saved === null)
			return Tooltip(h, {
				text: intl.formatMessage(messages.loadingProfile),
				side: 'right',
				trigger: railButton(intl.formatMessage(messages.loadingProfile))
					.class('pointer-events-none')
					.disabled(true)
					.children(SpinnerIcon(h).class('text-secondary')),
			})
		if (signedIn === null && saved.length === 0)
			return Tooltip(h, {
				text: intl.formatMessage(messages.signIn),
				side: 'right',
				trigger: railButton(intl.formatMessage(messages.signIn))
					.on('click', Message.ClickedSignIn({ addAccount: false }))
					.children(LogInIcon(h).class('text-brand')),
			})

		const account = AsyncResult.getOrElse(h.queries.account, () => null)
		const me = account?._tag === 'Known' && account.user.id === signedIn ? account.user : undefined
		const users = AsyncResult.getOrElse(h.queries.users, () => [])
		const accounts: ReadonlyArray<ActionMenuOption<typeof Message.Type>> = [
			...saved.map((id) => {
				const user = userOf(users, id)
				return {
					id: `account-${id}`,
					label: user?.username ?? id,
					leading: Avatar(h, {
						key: `avatar-${id}`,
						props: { src: user?.avatarUrl ?? null, size: '1.25rem', circle: true },
					}),
					selected: id === signedIn,
					onPick: Message.ClickedSwitch({ userId: id }),
					trailing: {
						label: intl.formatMessage(messages.removeAccount),
						icon: XIcon,
						onPick: Message.ClickedRemove({ userId: id }),
					},
				}
			}),
			{
				id: 'add-account',
				label: intl.formatMessage(messages.addAccount),
				icon: PlusIcon,
				divided: true,
				onPick: Message.ClickedSignIn({ addAccount: true }),
			},
		]
		const label = intl.formatMessage(signedIn === null ? messages.signIn : messages.modrinthAccount)
		const menu = ActionMenu(h, {
			key: 'account',
			label,
			open: model.menu,
			onOpenChange: (open) => Message.ToggledMenu({ open }),
			side: 'right',
			sideOffset: 4,
			options:
				signedIn === null
					? accounts
					: [
							...(me === undefined
								? []
								: [
										{
											id: 'view-profile',
											label: intl.formatMessage(messages.viewProfile),
											icon: UserIcon,
											href: AppRoute.User.href({ params: { user: me.username } }),
										},
									]),
							{
								id: 'add-friend',
								label: intl.formatMessage(messages.addFriend),
								icon: UserPlusIcon,
								onPick: Message.ClickedAddFriend(),
							},
							...(developerMode
								? [
										{
											id: 'flags',
											label: intl.formatMessage(commonSettingsMessages.featureFlags),
											icon: ToggleRightIcon,
											onPick: Message.ClickedFeatureFlags(),
										},
									]
								: []),
							{
								id: 'switch-account',
								label: intl.formatMessage(messages.switchAccount),
								icon: ArrowLeftRightIcon,
								divided: true,
								submenu: {
									open: model.switcher,
									onOpenChange: (open) => Message.ToggledSwitcher({ open }),
									options: accounts,
								},
							},
							{
								id: 'sign-out',
								label: intl.formatMessage(commonMessages.signOutButton),
								icon: LogOutIcon,
								danger: true,
								onPick: Message.ClickedSignOut(),
							},
						],
			view: (t) =>
				Tooltip(h, {
					text: label,
					side: 'right',
					trigger: t.button(railButton(label)).children(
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
					),
				}),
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
			const accounts = AsyncResult.isSuccess(h.queries.accounts) ? h.queries.accounts.value : null
			const failed = AsyncResult.isFailure(h.queries.accounts)
			return AccountMenu(h, {
				props: {
					signedIn: accounts?.signedIn?.userId ?? null,
					saved: accounts?.saved ?? (failed ? [] : null),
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
				SwitchAccount.layer,
				RemoveAccount.layer,
				SignOut.layer,
			),
		),
	)
