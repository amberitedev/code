import { Backend } from '@amberite/client-runtime/backend'
import { Desktop } from '@amberite/client-runtime/desktop'
import { WatchAccount } from '@amberite/client-runtime/queries/desktop'
import {
	MinecraftAccountTaken,
	MinecraftSignInFailed,
	SignInFailed,
	TooManyMinecraftAccounts,
} from '@amberite/contracts/accounts'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { ActionMenu } from '@amberite/ui/components/floating/ActionMenu'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { SettingsCard, SettingsRow } from '@amberite/ui/layouts/shared/settings/SettingsRows'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import MoreHorizontalIcon from '@modrinth/assets/icons/more-horizontal.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
	minecraftAccountMessages,
	MinecraftSignInErrorModal,
} from '../account/components/MinecraftAccounts.ts'
import { minecraftAccount } from '../account/components/MinecraftHead.ts'
import { LinkMinecraftAccount } from '../account/sign-in.ts'
import { linkFailedNotification } from '../account/sign-in-failure.ts'

export const accountMessages = defineMessages({
	linked: { id: 'settings.account.linked.title', defaultMessage: 'Minecraft accounts' },
	linkedDescription: {
		id: 'settings.account.linked.description',
		defaultMessage:
			'You can sign in to Amberite with any of these, and friends find you by any of their names. The main one gives you your username. Microsoft asks you to sign in to an account before it is linked.',
	},
	main: { id: 'settings.account.main-account', defaultMessage: 'Main account' },
	makeMain: { id: 'settings.account.make-main', defaultMessage: 'Make main' },
	unlink: { id: 'settings.account.unlink-account', defaultMessage: 'Unlink' },
	options: { id: 'settings.account.options', defaultMessage: 'Options for {name}' },
	loadFailed: {
		id: 'settings.account.load-failed',
		defaultMessage: 'Could not load your Minecraft accounts. Check your connection.',
	},
	changeFailed: {
		id: 'settings.account.change-failed',
		defaultMessage: 'Could not change your Minecraft accounts',
	},
	deleteTitle: { id: 'settings.account.delete.title', defaultMessage: 'Delete account' },
	deleteDescription: {
		id: 'settings.account.delete.description',
		defaultMessage:
			'Deletes your Amberite account, your friends list and everything you share. Your instances and Minecraft accounts stay on this computer. This cannot be undone.',
	},
	deleteConfirm: {
		id: 'settings.account.delete.confirm.title',
		defaultMessage: 'Are you sure you want to delete your account?',
	},
	deleteProceed: {
		id: 'settings.account.delete.confirm.proceed',
		defaultMessage: 'Delete this account',
	},
	deleteFailed: {
		id: 'settings.account.delete.failed',
		defaultMessage: 'Could not delete your account',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedLink: {},
	FailedLink: {
		failure: Schema.Union([SignInFailed, MinecraftAccountTaken, TooManyMinecraftAccounts]),
	},
	FailedSignIn: { failure: MinecraftSignInFailed },
	HidFailure: {},
	ToggledMenu: { id: Schema.String, open: Schema.Boolean },
	ClickedUnlink: { id: Schema.String },
	ClickedMakeMain: { id: Schema.String },
	ClickedRetry: {},
	ClickedDelete: {},
	ConfirmedDelete: {},
	HidDelete: {},
	Failed: { title: Schema.Literals(['changeFailed', 'deleteFailed']), detail: Schema.String },
	Done: {},
})

const failed = (title: 'changeFailed' | 'deleteFailed') => (error: { readonly message: string }) =>
	Effect.succeed(Message.Failed({ title, detail: error.message }))

export class UnlinkMinecraftAccount extends Command.Service<UnlinkMinecraftAccount>()(
	'settings/UnlinkMinecraftAccount',
	{
		args: { id: Schema.String },
		success: Message,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Backend, Desktop]),
			([backend, desktop]) =>
				({ id }) =>
					backend
						.UnlinkMinecraftAccount({ id })
						.pipe(
							Effect.andThen(desktop.RefreshAccount().pipe(Effect.ignore)),
							Effect.as(Message.Done()),
							Effect.catch(failed('changeFailed')),
						),
		),
	)
}

export class SetMainMinecraftAccount extends Command.Service<SetMainMinecraftAccount>()(
	'settings/SetMainMinecraftAccount',
	{
		args: { id: Schema.String },
		success: Message,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Backend, Desktop]),
			([backend, desktop]) =>
				({ id }) =>
					backend
						.SetMainMinecraftAccount({ id })
						.pipe(
							Effect.andThen(desktop.RefreshAccount().pipe(Effect.ignore)),
							Effect.as(Message.Done()),
							Effect.catch(failed('changeFailed')),
						),
		),
	)
}

/** Tries the backend again. The tab shows how that goes. */
export class RetryAccount extends Command.Service<RetryAccount>()('settings/RetryAccount') {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.RefreshAccount().pipe(Effect.ignore)),
	)
}

/** Deletes the Amberite account, then forgets it on this computer, which signs out. */
class DeleteAccount extends Command.Service<DeleteAccount>()('settings/DeleteAccount', {
	args: { userId: Schema.String },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Backend, Desktop]),
			([backend, desktop]) =>
				({ userId }) =>
					backend
						.DeleteUser({ id: userId })
						.pipe(
							Effect.andThen(desktop.RemoveAccount({ userId })),
							Effect.as(Message.Done()),
							Effect.catch(failed('deleteFailed')),
						),
		),
	)
}

/**
 * The Minecraft accounts linked to the signed-in Amberite account, and deleting it. `between` goes
 * above the deletion, which is last on the page.
 */
export const AccountTabNoDeps = Html.component({
	name: 'AccountTab',
	props: Schema.Struct({ userId: Schema.String }),
	model: Schema.Struct({
		failure: Schema.NullOr(MinecraftSignInFailed),
		deleting: Schema.Boolean,
		/** The account whose menu is open. */
		menu: Schema.NullOr(Schema.String),
	}),
	message: Message,
	slots: ['between'],
	reads: { intl: I18n },
	queries: {
		account: { query: WatchAccount, args: () => ({}) },
	},
}).make({
	init: () => ({ failure: null, deleting: false, menu: null }),
	update: {
		ClickedLink: ($) =>
			$.run(
				LinkMinecraftAccount.make().pipe(
					Command.match({
						onSuccess: () => Message.HidFailure(),
						onFailure: (failure) =>
							failure._tag === 'MinecraftSignInFailed'
								? Message.FailedSignIn({ failure })
								: Message.FailedLink({ failure }),
					}),
				),
			),
		FailedLink: ($, { failure }) =>
			$.evolve({ failure: () => null }).send(
				Notifications,
				NotificationChange.Added({ notification: linkFailedNotification($.reads.intl, failure) }),
			),
		FailedSignIn: ($, { failure }) => $.evolve({ failure: () => failure }),
		HidFailure: ($) => $.evolve({ failure: () => null }),
		ToggledMenu: ($, { id, open }) => $.evolve({ menu: () => (open ? id : null) }),
		ClickedUnlink: ($, { id }) => $.run(UnlinkMinecraftAccount.make({ id })),
		ClickedMakeMain: ($, { id }) => $.run(SetMainMinecraftAccount.make({ id })),
		ClickedRetry: ($) => $.run(RetryAccount.make().pipe(Command.asNoop)),
		ClickedDelete: ($) => $.evolve({ deleting: true }),
		HidDelete: ($) => $.evolve({ deleting: false }),
		ConfirmedDelete: ($) =>
			$.evolve({ deleting: false }).run(DeleteAccount.make({ userId: $.props.userId })),
		Failed: ($, { title, detail }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(accountMessages[title]),
						text: detail,
						type: 'error',
					},
				}),
			),
		Done: ($) => $.model,
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const account = AsyncResult.getOrElse(h.queries.account, () => null)
		const linked =
			account?._tag === 'Known' && account.user.id === h.props.userId
				? account.minecraftAccounts
				: null
		const main = linked?.find((account) => account.main)
		const busy =
			h.isRunning(LinkMinecraftAccount) ||
			h.isRunning(UnlinkMinecraftAccount) ||
			h.isRunning(SetMainMinecraftAccount) ||
			h.isRunning(DeleteAccount)
		const row = 'flex items-center gap-3 px-4 py-2.5'
		const accountRow = (account: { id: string; name: string; main: boolean }) =>
			h.div
				.key(account.id)
				.class(row)
				.children(
					minecraftAccount(h, {
						...account,
						label: t(
							account.main ? accountMessages.main : minecraftAccountMessages.minecraftAccount,
						),
					}),
					account.main
						? // As wide as the other rows' menu button, so that the two line up.
							h.span
								.class('flex size-10 shrink-0 items-center justify-center')
								.children(CheckIcon(h).class('size-5 text-brand').attr('aria-hidden', 'true'))
						: ActionMenu(h, {
								key: `menu-${account.id}`,
								label: t(accountMessages.options, { name: account.name }),
								open: model.menu === account.id,
								onOpenChange: (open) => Message.ToggledMenu({ id: account.id, open }),
								options: [
									{
										id: 'make-main',
										label: t(accountMessages.makeMain),
										icon: CheckIcon,
										disabled: busy,
										onPick: Message.ClickedMakeMain({ id: account.id }),
									},
									{
										id: 'unlink',
										label: t(accountMessages.unlink),
										icon: UnlinkIcon,
										danger: true,
										disabled: busy,
										onPick: Message.ClickedUnlink({ id: account.id }),
									},
								],
								view: (triggers) =>
									triggers
										.button(
											IconButton(h, {
												label: t(accountMessages.options, { name: account.name }),
												type: 'quiet',
											}),
										)
										.children(MoreHorizontalIcon(h)),
							}),
				)
		return h.div.class('flex flex-col gap-6').children(
			h.div.attr('data-setting', 'minecraft-accounts').children(
				SettingsCard(h, {
					title: t(accountMessages.linked),
					info: t(accountMessages.linkedDescription),
					children: [
						...(account?._tag === 'Unreachable'
							? [
									h.div
										.key('failed')
										.class(row)
										.children(
											h.p
												.attr('role', 'alert')
												.class('m-0 text-red')
												.children(t(accountMessages.loadFailed)),
											Button(h, { size: 'sm' })
												.on('click', Message.ClickedRetry())
												.children(t(commonMessages.retryButton)),
										),
								]
							: linked === null
								? [
										h.div
											.key('loading')
											.class(row, 'text-secondary')
											.children(
												SpinnerIcon(h).class('size-5').attr('aria-hidden', 'true'),
												t(commonMessages.loadingLabel),
											),
									]
								: linked.map(accountRow)),
						h.button
							.key('add')
							.attr('type', 'button')
							.disabled(busy)
							.class(
								row,
								'w-full cursor-pointer rounded-b-[inherit] bg-transparent text-base font-semibold text-contrast hover:bg-surface-4 focus-visible:bg-surface-4 disabled:cursor-not-allowed disabled:opacity-50',
							)
							.on('click', Message.ClickedLink())
							.children(
								h.span
									.class('flex size-9 shrink-0 items-center justify-center')
									.children(
										h.isRunning(LinkMinecraftAccount)
											? SpinnerIcon(h).class('size-5').attr('aria-hidden', 'true')
											: PlusIcon(h).class('size-5').attr('aria-hidden', 'true'),
									),
								t(minecraftAccountMessages.addAccount),
							),
					],
				}),
			),
			h.slots.between,
			SettingsCard(h, {
				children: SettingsRow(h, {
					id: 'delete-account',
					title: t(accountMessages.deleteTitle),
					description: t(accountMessages.deleteDescription),
					control: Button(h, {
						type: 'colored',
						color: 'red',
						disabled: busy || main === undefined,
					})
						.on('click', Message.ClickedDelete())
						.children(TrashIcon(h), t(accountMessages.deleteTitle)),
				}),
			}),
			ConfirmModal(h, {
				props: {
					open: model.deleting,
					title: t(accountMessages.deleteConfirm),
					description: t(accountMessages.deleteDescription),
					hasToType: true,
					confirmationText: main?.name ?? '',
					proceedLabel: t(accountMessages.deleteProceed),
				},
				onEmit: {
					Proceed: () => Message.ConfirmedDelete(),
					Hide: () => Message.HidDelete(),
					AfterHide: () => undefined,
				},
			}),
			MinecraftSignInErrorModal(h, {
				props: { failure: model.failure, signingIn: h.isRunning(LinkMinecraftAccount) },
				onEmit: {
					Hide: () => Message.HidFailure(),
					SignInAgain: () => Message.ClickedLink(),
				},
			}),
		)
	},
})

export const AccountTab = AccountTabNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchAccount.layer,
			LinkMinecraftAccount.layer,
			RetryAccount.layer,
			UnlinkMinecraftAccount.layer,
			SetMainMinecraftAccount.layer,
			DeleteAccount.layer,
		),
	),
)
