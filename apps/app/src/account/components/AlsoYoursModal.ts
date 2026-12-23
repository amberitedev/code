import { WatchMinecraftAccounts } from '@amberite/client-runtime/queries/desktop'
import { NotLinked, SignInFailed, TooManyMinecraftAccounts } from '@amberite/contracts/accounts'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import LinkIcon from '@modrinth/assets/icons/link.svg?view'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AccountWindows, AnsweredAlsoYours } from '../windows.ts'
import { LinkMinecraftAccounts } from '../sign-in.ts'
import { linkFailedNotification, notLinkedNotification } from '../sign-in-failure.ts'
import { minecraftName } from './MinecraftHead.ts'

const messages = defineMessages({
	header: { id: 'app.also-yours.header', defaultMessage: 'Are any of these also yours?' },
	description: {
		id: 'app.also-yours.description',
		defaultMessage:
			'Friends can then find you by any of their names, and you can sign in with any of them. You can change this in the settings later.',
	},
	notNow: { id: 'app.also-yours.not-now', defaultMessage: 'Not now' },
	link: {
		id: 'app.also-yours.link',
		defaultMessage:
			'{count, plural, =0 {Link accounts} one {Link # account} other {Link # accounts}}',
	},
})

const Message = UiSchema.TaggedEnum({
	Ticked: { id: Schema.String, value: Schema.Boolean },
	ClickedLink: {},
	Linked: { unlinked: Schema.Array(NotLinked) },
	Failed: { failure: Schema.Union([SignInFailed, TooManyMinecraftAccounts]) },
	Hid: {},
	AfterHid: {},
})

/**
 * Asks which of the launcher's other Minecraft accounts are the same person's. Nothing starts ticked, and
 * one account alone asks nothing.
 */
export const AlsoYoursModalNoDeps = Html.component({
	name: 'AlsoYoursModal',
	model: Schema.Struct({ ticked: Schema.Array(Schema.String) }),
	message: Message,
	reads: { intl: I18n, windows: AccountWindows },
	queries: { accounts: { query: WatchMinecraftAccounts, args: () => ({}) } },
}).make({
	init: () => ({ ticked: [] }),
	update: {
		Ticked: ($, { id, value }) =>
			$.evolve({
				ticked: (ticked) => (value ? [...ticked, id] : ticked.filter((other) => other !== id)),
			}),
		ClickedLink: ($) =>
			$.run(
				LinkMinecraftAccounts.make({ ids: $.model.ticked }).pipe(
					Command.match({
						onSuccess: (unlinked) => Message.Linked({ unlinked }),
						onFailure: (failure) => Message.Failed({ failure }),
					}),
				),
			),
		Linked: ($, { unlinked }) => {
			const accounts = AsyncResult.isSuccess($.queries.accounts) ? $.queries.accounts.value : []
			const answered = $.evolve({ ticked: () => [] }).send(AccountWindows, AnsweredAlsoYours())
			return unlinked.length === 0
				? answered
				: answered.send(
						Notifications,
						NotificationChange.Added({
							notification: notLinkedNotification($.reads.intl, unlinked, accounts),
						}),
					)
		},
		// It stays open, so they can try again.
		Failed: ($, { failure }) =>
			$.send(
				Notifications,
				NotificationChange.Added({ notification: linkFailedNotification($.reads.intl, failure) }),
			),
		Hid: ($) => $.evolve({ ticked: () => [] }).send(AccountWindows, AnsweredAlsoYours()),
		AfterHid: ($) => $.model,
	},
	view: (h, { ticked }) => {
		const t = h.reads.intl.formatMessage
		const minecraftId = h.reads.windows.alsoYours
		const others = AsyncResult.isSuccess(h.queries.accounts)
			? h.queries.accounts.value.filter(({ id }) => id !== minecraftId)
			: []
		const linking = h.isRunning(LinkMinecraftAccounts)
		return NewModal(h, {
			props: {
				open: minecraftId !== null && others.length > 0,
				header: t(messages.header),
				maxWidth: '28rem',
				width: '100%',
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.AfterHid() },
			slots: {
				body: h.div.class('flex flex-col gap-4').children(
					h.p.class('m-0 leading-6 text-primary').children(t(messages.description)),
					ScrollFade(h, {
						key: 'accounts',
						maxHeight: '20rem',
						content: h.ul.class('m-0 flex list-none flex-col gap-1.5 p-0').children(
							others.map((account) =>
								h.li.key(account.id).children(
									Checkbox(h, {
										key: `tick-${account.id}`,
										value: ticked.includes(account.id),
										disabled: linking,
										description: account.name,
										onInput: (value) => Message.Ticked({ id: account.id, value }),
										class: 'w-full rounded-xl bg-button-bg !px-3 !py-2',
										children: [
											h.span
												.class('flex min-w-0 flex-1 items-center gap-3')
												.children(...minecraftName(h, account)),
										],
									}),
								),
							),
						),
					}),
					h.div.class('grid grid-cols-2 gap-2').children(
						Button(h, { disabled: linking })
							.on('click', Message.Hid())
							.children(t(messages.notNow)),
						Button(h, {
							type: 'colored',
							color: 'brand',
							disabled: ticked.length === 0 || linking,
							loading: linking,
						})
							.on('click', Message.ClickedLink())
							.children(LinkIcon(h), t(messages.link, { count: ticked.length })),
					),
				),
			},
		})
	},
})

export const AlsoYoursModal = AlsoYoursModalNoDeps.pipe(
	Component.provide(Layer.mergeAll(WatchMinecraftAccounts.layer, LinkMinecraftAccounts.layer)),
)
