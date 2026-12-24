import { Backend } from '@amberite/client-runtime/backend'
import { Desktop } from '@amberite/client-runtime/desktop'
import { WatchAccount, WatchMinecraftAccounts } from '@amberite/client-runtime/queries/desktop'
import {
	MinecraftSignInFailed,
	NotLinked,
	SignInFailed,
	TooManyMinecraftAccounts,
} from '@amberite/contracts/accounts'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IconButton } from '@amberite/ui/components/base/buttons/IconButton'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
	MinecraftSignInErrorModal,
	SignInToMinecraft,
} from '../account/components/MinecraftAccounts.ts'
import { minecraftName } from '../account/components/MinecraftHead.ts'
import { LinkMinecraftAccounts } from '../account/sign-in.ts'
import { linkFailedNotification, notLinkedNotification } from '../account/sign-in-failure.ts'

const messages = defineMessages({
	linked: { id: 'settings.account.linked.title', defaultMessage: 'Minecraft accounts' },
	linkedDescription: {
		id: 'settings.account.linked.description',
		defaultMessage:
			'You can sign in to Amberite with any of these, and friends find you by any of their names. The main one gives you your username.',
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
	launcher: {
		id: 'settings.account.launcher.title',
		defaultMessage: 'Not linked, but in the launcher',
	},
	link: { id: 'settings.account.link', defaultMessage: 'Link' },
	linkAnother: {
		id: 'settings.account.link-another',
		defaultMessage: 'Link another Minecraft account',
	},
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
		id: 'settings.account.delete.confirm',
		defaultMessage: 'Delete your Amberite account?',
	},
	deleteFailed: {
		id: 'settings.account.delete.failed',
		defaultMessage: 'Could not delete your account',
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedLink: { id: Schema.String },
	Linked: { unlinked: Schema.Array(NotLinked) },
	FailedLink: { failure: Schema.Union([SignInFailed, TooManyMinecraftAccounts]) },
	ClickedLinkAnother: {},
	/** Null when Microsoft's window was closed. */
	Added: { id: Schema.NullOr(Schema.String) },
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
class RetryAccount extends Command.Service<RetryAccount>()('settings/RetryAccount', {
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () => desktop.RefreshAccount().pipe(Effect.ignore, Effect.as(Message.Done())),
		),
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

const link = (id: string) =>
	LinkMinecraftAccounts.make({ ids: [id] }).pipe(
		Command.match({
			onSuccess: (unlinked) => Message.Linked({ unlinked }),
			onFailure: (failure) => Message.FailedLink({ failure }),
		}),
	)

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
		launcher: { query: WatchMinecraftAccounts, args: () => ({}) },
	},
}).make({
	init: () => ({ failure: null, deleting: false }),
	update: {
		ClickedLink: ($, { id }) => $.run(link(id)),
		Linked: ($, { unlinked }) => {
			const launcher = AsyncResult.isSuccess($.queries.launcher) ? $.queries.launcher.value : []
			return unlinked.length === 0
				? $.model
				: $.send(
						Notifications,
						NotificationChange.Added({
							notification: notLinkedNotification($.reads.intl, unlinked, launcher),
						}),
					)
		},
		FailedLink: ($, { failure }) =>
			$.send(
				Notifications,
				NotificationChange.Added({ notification: linkFailedNotification($.reads.intl, failure) }),
			),
		ClickedLinkAnother: ($) =>
			$.evolve({ failure: null }).run(
				SignInToMinecraft.make().pipe(
					Command.match({
						onSuccess: (signedIn) => Message.Added({ id: signedIn?.minecraftId ?? null }),
						onFailure: (failure) => Message.FailedSignIn({ failure }),
					}),
				),
			),
		Added: ($, { id }) => (id === null ? $.model : $.run(link(id))),
		FailedSignIn: ($, { failure }) => $.evolve({ failure: () => failure }),
		HidFailure: ($) => $.evolve({ failure: () => null }),
		ClickedUnlink: ($, { id }) => $.run(UnlinkMinecraftAccount.make({ id })),
		ClickedMakeMain: ($, { id }) => $.run(SetMainMinecraftAccount.make({ id })),
		ClickedRetry: ($) => $.run(RetryAccount.make()),
		ClickedDelete: ($) => $.evolve({ deleting: true }),
		HidDelete: ($) => $.evolve({ deleting: false }),
		ConfirmedDelete: ($) =>
			$.evolve({ deleting: false }).run(DeleteAccount.make({ userId: $.props.userId })),
		Failed: ($, { title, detail }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages[title]),
						text: detail,
						type: 'error',
					},
				}),
			),
		Done: ($) => $.model,
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const { launcher } = h.queries
		const account = AsyncResult.getOrElse(h.queries.account, () => null)
		const linked =
			account?._tag === 'Known' && account.user.id === h.props.userId
				? account.minecraftAccounts
				: null
		const mine = linked ?? []
		const main = mine.find((account) => account.main)
		const others =
			AsyncResult.isSuccess(launcher) && linked !== null
				? launcher.value.filter(({ id }) => !mine.some((account) => account.id === id))
				: []
		const busy =
			h.isRunning(LinkMinecraftAccounts) ||
			h.isRunning(SignInToMinecraft) ||
			h.isRunning(UnlinkMinecraftAccount) ||
			h.isRunning(SetMainMinecraftAccount) ||
			h.isRunning(DeleteAccount)
		const heading = (text: string) =>
			h.h2.class('m-0 text-lg font-semibold text-contrast').children(text)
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
									.children(t(messages.main))
							: Button(h, { size: 'sm', disabled: busy })
									.key('make-main')
									.on('click', Message.ClickedMakeMain({ id: account.id }))
									.children(t(messages.makeMain)),
						Tooltip(h, {
							key: `unlink-${account.id}`,
							text: account.main
								? t(mine.length === 1 ? messages.unlinkLast : messages.unlinkMain)
								: t(messages.unlink, { name: account.name }),
							trigger: IconButton(h, {
								label: t(messages.unlink, { name: account.name }),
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
			h.section.class('flex flex-col gap-2.5').children(
				heading(t(messages.linked)),
				h.p.class('m-0 text-secondary').children(t(messages.linkedDescription)),
				account?._tag === 'Unreachable'
					? h.div
							.key('failed')
							.class('flex items-center gap-3')
							.children(
								h.p.attr('role', 'alert').class('m-0 text-red').children(t(messages.loadFailed)),
								Button(h, { size: 'sm' })
									.on('click', Message.ClickedRetry())
									.children(t(commonMessages.retryButton)),
							)
					: list.key('linked'),
				others.length > 0 &&
					h.div
						.key('launcher')
						.class('mt-2 flex flex-col gap-2.5')
						.children(
							h.h3
								.class('m-0 text-base font-semibold text-contrast')
								.children(t(messages.launcher)),
							h.ul.class('m-0 flex list-none flex-col gap-1.5 p-0').children(
								others.map((account) =>
									h.li
										.key(account.id)
										.class(ROW)
										.children(
											...minecraftName(h, account),
											Button(h, { size: 'sm', disabled: busy })
												.on('click', Message.ClickedLink({ id: account.id }))
												.children(LinkIcon(h), t(messages.link)),
										),
								),
							),
						),
				Button(h, { disabled: busy, loading: h.isRunning(SignInToMinecraft) })
					.key('another')
					.class('self-start')
					.on('click', Message.ClickedLinkAnother())
					.children(PlusIcon(h), t(messages.linkAnother)),
			),
			h.hr.class('m-0 h-px w-full border-none bg-divider').attr('aria-hidden', 'true'),
			h.section.class('flex flex-col gap-2.5').children(
				heading(t(messages.deleteTitle)),
				h.p.class('m-0 text-secondary').children(t(messages.deleteDescription)),
				Button(h, { type: 'colored', color: 'red', disabled: busy || main === undefined })
					.class('self-start')
					.on('click', Message.ClickedDelete())
					.children(TrashIcon(h), t(messages.deleteTitle)),
			),
			ConfirmModal(h, {
				props: {
					open: model.deleting,
					title: t(messages.deleteConfirm),
					description: t(messages.deleteDescription),
					hasToType: true,
					confirmationText: main?.name ?? '',
					proceedLabel: t(messages.deleteTitle),
				},
				onEmit: {
					Proceed: () => Message.ConfirmedDelete(),
					Hide: () => Message.HidDelete(),
					AfterHide: () => undefined,
				},
			}),
			MinecraftSignInErrorModal(h, {
				props: { failure: model.failure },
				onEmit: {
					Hide: () => Message.HidFailure(),
					SignInAgain: () => Message.ClickedLinkAnother(),
				},
			}),
		)
	},
})

export const AccountTab = AccountTabNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchAccount.layer,
			WatchMinecraftAccounts.layer,
			LinkMinecraftAccounts.layer,
			RetryAccount.layer,
			SignInToMinecraft.layer,
			UnlinkMinecraftAccount.layer,
			SetMainMinecraftAccount.layer,
			DeleteAccount.layer,
		),
	),
)
