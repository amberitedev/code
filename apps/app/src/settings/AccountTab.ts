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
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { SettingsCard, SettingsRow } from '@amberite/ui/layouts/shared/settings/SettingsRows'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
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

import { MinecraftSignInErrorModal } from '../account/components/MinecraftAccounts.ts'
import { minecraftName } from '../account/components/MinecraftHead.ts'
import { LinkMinecraftAccount } from '../account/sign-in.ts'
import { linkFailedNotification } from '../account/sign-in-failure.ts'

export const accountMessages = defineMessages({
	linked: { id: 'settings.account.linked.title', defaultMessage: 'Minecraft accounts' },
	linkedDescription: {
		id: 'settings.account.linked.description',
		defaultMessage:
			'You can sign in to Amberite with any of these, and friends find you by any of their names. The main one gives you your username. Microsoft asks you to sign in to an account before it is linked.',
	},
	main: { id: 'settings.account.main', defaultMessage: 'Main' },
	makeMain: { id: 'settings.account.make-main', defaultMessage: 'Make main' },
	unlink: { id: 'settings.account.unlink', defaultMessage: 'Unlink {name}' },
	unlinkMain: {
		id: 'settings.account.unlink-main',
		defaultMessage: 'Make another account your main one before unlinking this one.',
	},
	unlinkLast: {
		id: 'settings.account.unlink-last',
		defaultMessage: 'This is the only account you can sign in with.',
	},
	link: { id: 'settings.account.link', defaultMessage: 'Link a Minecraft account' },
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

const ROW = 'flex min-h-12 items-center gap-3 rounded-xl bg-surface-2 px-3 py-2'

/** The Minecraft accounts linked to the signed-in Amberite account, and deleting it. */
export const AccountTabNoDeps = Html.component({
	name: 'AccountTab',
	props: Schema.Struct({ userId: Schema.String }),
	model: Schema.Struct({
		failure: Schema.NullOr(MinecraftSignInFailed),
		deleting: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		account: { query: WatchAccount, args: () => ({}) },
	},
}).make({
	init: () => ({ failure: null, deleting: false }),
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
		const mine = linked ?? []
		const main = mine.find((account) => account.main)
		const busy =
			h.isRunning(LinkMinecraftAccount) ||
			h.isRunning(UnlinkMinecraftAccount) ||
			h.isRunning(SetMainMinecraftAccount) ||
			h.isRunning(DeleteAccount)
		const list = h.ul.class('m-0 flex list-none flex-col gap-1.5 p-0').children(
			mine.map((account) =>
				h.li
					.key(account.id)
					.class(ROW)
					.children(
						...minecraftName(h, account),
						account.main
							? h.span
									.key('main')
									.class('rounded-full bg-button-bg px-2.5 py-1 text-sm font-semibold')
									.children(t(accountMessages.main))
							: Button(h, { size: 'sm', disabled: busy })
									.key('make-main')
									.on('click', Message.ClickedMakeMain({ id: account.id }))
									.children(t(accountMessages.makeMain)),
						Tooltip(h, {
							key: `unlink-${account.id}`,
							text: account.main
								? t(mine.length === 1 ? accountMessages.unlinkLast : accountMessages.unlinkMain)
								: t(accountMessages.unlink, { name: account.name }),
							trigger: IconButton(h, {
								label: t(accountMessages.unlink, { name: account.name }),
								size: 'sm',
								disabled: busy || account.main,
							})
								.on('click', Message.ClickedUnlink({ id: account.id }))
								.children(UnlinkIcon(h)),
						}),
					),
			),
		)
		return h.div.class('flex flex-col gap-6').children(
			SettingsCard(h, {
				children: SettingsRow(h, {
					id: 'minecraft-accounts',
					title: t(accountMessages.linked),
					description: t(accountMessages.linkedDescription),
					children: [
						account?._tag === 'Unreachable'
							? h.div
									.key('failed')
									.class('flex items-center gap-3')
									.children(
										h.p
											.attr('role', 'alert')
											.class('m-0 text-red')
											.children(t(accountMessages.loadFailed)),
										Button(h, { size: 'sm' })
											.on('click', Message.ClickedRetry())
											.children(t(commonMessages.retryButton)),
									)
							: linked === null
								? h.div
										.key('loading')
										.class('flex items-center gap-2 text-secondary')
										.children(
											SpinnerIcon(h).class('size-5').attr('aria-hidden', 'true'),
											t(commonMessages.loadingLabel),
										)
								: list.key('linked'),
						Button(h, { disabled: busy, loading: h.isRunning(LinkMinecraftAccount) })
							.key('link')
							.class('self-start')
							.on('click', Message.ClickedLink())
							.children(PlusIcon(h), t(accountMessages.link)),
					],
				}),
			}),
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
