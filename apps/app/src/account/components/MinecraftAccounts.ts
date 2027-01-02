import { Desktop } from '@amberite/client-runtime/desktop'
import { WatchMinecraftAccounts } from '@amberite/client-runtime/queries/desktop'
import { MinecraftSignInFailed } from '@amberite/contracts/accounts'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { InnerHtml } from '@amberite/ui/directives/html'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import LogInIcon from '@modrinth/assets/icons/log-in.svg?view'
import MessagesSquareIcon from '@modrinth/assets/icons/messages-square.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { DebugInformation } from '../../troubleshooting/DebugInformation.ts'
import { minecraftAuthErrors } from '../minecraft-sign-in-errors.ts'
import { minecraftHead } from './MinecraftHead.ts'

const messages = defineMessages({
	addAccount: { id: 'minecraft-account.add-account', defaultMessage: 'Add account' },
	removeAccount: { id: 'minecraft-account.remove-account', defaultMessage: 'Remove account' },
	selectAccount: { id: 'minecraft-account.select-account', defaultMessage: 'Select account' },
	minecraftAccount: { id: 'minecraft-account.label', defaultMessage: 'Minecraft account' },
	signInToMinecraft: { id: 'minecraft-account.sign-in', defaultMessage: 'Sign in to Minecraft' },
})

const asFailure = (error: { readonly message: string }) =>
	new MinecraftSignInFailed({ reason: 'unknown', detail: error.message })

/**
 * Signs in to Minecraft in its own window and plays as the new account. Closing the window is no
 * failure. Someone who never signed in to Amberite here is signed in to it too. The sidebar's card,
 * the onboarding checklist and the failure modal each offer it.
 */
export class SignInToMinecraft extends Command.Service<SignInToMinecraft>()(
	'account/SignInToMinecraft',
	{ error: MinecraftSignInFailed, mode: 'switch' },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.SignInToMinecraft().pipe(
					Effect.catchTags({
						SignInCanceled: () => Effect.void,
						RpcClientError: (error) => Effect.fail(asFailure(error)),
					}),
					// The card waits on this, so even a bug must end it.
					Effect.catchDefect((defect) => Effect.fail(asFailure({ message: String(defect) }))),
				),
		),
	)
}

export class SetActiveMinecraftAccount extends Command.Service<SetActiveMinecraftAccount>()(
	'account/SetActiveMinecraftAccount',
	{ args: { id: Schema.String }, error: Schema.String },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ id }) =>
					desktop.SetActiveMinecraftAccount({ id }).pipe(Effect.mapError((error) => error.message)),
		),
	)
}

class RemoveMinecraftAccount extends Command.Service<RemoveMinecraftAccount>()(
	'account/RemoveMinecraftAccount',
	{ args: { id: Schema.String }, error: Schema.String },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ id }) =>
					desktop.RemoveMinecraftAccount({ id }).pipe(Effect.mapError((error) => error.message)),
		),
	)
}

const ModalMessage = UiSchema.TaggedEnum({ Hid: {}, ClickedSignInAgain: {} })

const MinecraftSignInErrorEvents = UiSchema.TaggedEnum({ Hide: {}, SignInAgain: {} })

/**
 * Why a Minecraft sign-in failed and how to fix it, or, for a failure it cannot name, where to
 * look. The parent owns `failure`: null closes it. It stays open while the user signs in again.
 */
export const MinecraftSignInErrorModal = Html.component({
	name: 'MinecraftSignInErrorModal',
	props: Schema.Struct({
		failure: Schema.NullOr(MinecraftSignInFailed),
		signingIn: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Null,
	message: ModalMessage,
	events: MinecraftSignInErrorEvents,
	// Admonition reads the translations.
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		Hid: ($) => $.emit(MinecraftSignInErrorEvents.Hide()),
		ClickedSignInAgain: ($) => $.emit(MinecraftSignInErrorEvents.SignInAgain()),
	},
	view: (h) => {
		const { failure } = h.props
		const known =
			failure === null || failure.reason === 'unknown' ? null : minecraftAuthErrors[failure.reason]
		return NewModal(h, {
			props: { open: failure !== null, header: 'Sign in Failed', maxWidth: '548px' },
			onEmit: { Hide: () => ModalMessage.Hid(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-6').children(
					Admonition(h, {
						type: 'warning',
						body: "We couldn't sign you into your Microsoft account. This may be due to account restrictions or regional limitations.",
					}).class('shadow-none'),
					h.div.class('flex flex-col gap-3 rounded-2xl bg-surface-2 p-4 px-5').children(
						known === null
							? h.div
									.key('unknown')
									.class('flex flex-col gap-1.5')
									.children(
										h.h3.class('m-0 text-base font-bold').children('Unknown error'),
										h.p
											.class('m-0 text-sm text-secondary')
											.children(
												'We don’t recognize this error and can’t recommend specific steps to resolve it.',
											),
										h.p
											.class('m-0 text-sm text-secondary')
											.children(
												'Try visiting ',
												h.a
													.attr('href', 'https://www.minecraft.net/en-us/login')
													.class('font-medium text-info underline')
													.children('Minecraft Login'),
												' and signing in, as it may prompt you with the necessary steps. You can also contact support and we can look into it further.',
											),
									)
							: h.div
									.key('known')
									.class('flex flex-col gap-3')
									.children(
										h.div
											.class('flex flex-col gap-1.5')
											.children(
												h.h3.class('m-0 text-base font-bold').children('What we think happened'),
												h.p.class('m-0 text-sm text-secondary').children(known.whatHappened),
											),
										h.div.class('flex flex-col gap-1.5').children(
											h.h3.class('m-0 text-base font-bold').children('How to fix it'),
											h.ol.class('m-0 flex list-none flex-col gap-2 pl-0').children(
												known.stepsToFix.map((step, index) =>
													h.li
														.key(String(index))
														.class('flex items-baseline gap-2')
														.children(
															h.span
																.class(
																	'inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-solid border-surface-5 bg-surface-4 text-xs font-medium',
																)
																.children(String(index + 1)),
															h.span
																.class('text-sm [&_a]:font-medium [&_a]:text-info [&_a]:underline')
																.pipe((span) =>
																	// Only a step with a link holds HTML.
																	step.includes('<')
																		? span.onMount(InnerHtml({ html: step }))
																		: span.children(step),
																),
														),
												),
											),
										),
									),
					),
					h.div.class('flex items-center gap-1').children(
						ButtonLink(h, { href: 'https://support.modrinth.com' })
							.class('flex-1')
							.on('click', ModalMessage.Hid())
							.children(MessagesSquareIcon(h), ' Contact support'),
						Button(h, {
							type: 'colored',
							color: 'brand',
							disabled: h.props.signingIn === true,
						})
							.class('flex-1')
							.on('click', ModalMessage.ClickedSignInAgain())
							.children(LogInIcon(h), ' Sign in again'),
					),
					failure !== null &&
						DebugInformation(h, {
							key: 'debug',
							props: { text: failure.detail || 'No error message.', open: false },
						}),
				),
			},
		})
	},
})

const ITEM =
	'flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border-none bg-transparent px-3 py-2 text-left text-base leading-5 font-semibold hover:bg-surface-4 focus-visible:bg-surface-4 disabled:cursor-not-allowed disabled:opacity-50'

const ACCOUNT_ROW =
	'group/account flex w-full cursor-pointer items-center gap-2 rounded-lg border border-solid border-surface-5 bg-surface-3 px-3 py-2 text-left font-semibold transition-colors hover:bg-surface-4 focus-visible:bg-surface-4 aria-expanded:bg-surface-4'

const Message = UiSchema.TaggedEnum({
	ClickedSignIn: {},
	SignedIn: {},
	FailedSignIn: { failure: MinecraftSignInFailed },
	ClickedSetActive: { id: Schema.String },
	ClickedRemove: { id: Schema.String },
	ChangedAccounts: {},
	FailedChange: { detail: Schema.String },
	HidFailure: {},
})

const changed = Command.match({
	onSuccess: () => Message.ChangedAccounts(),
	onFailure: (detail: string) => Message.FailedChange({ detail }),
})

/**
 * The sidebar's "Playing as" card: the account games launch with, and a menu to switch, remove or
 * add accounts.
 */
export const MinecraftAccountsCardNoDeps = Html.component({
	name: 'MinecraftAccountsCard',
	model: Schema.Struct({
		signingIn: Schema.Boolean,
		failure: Schema.NullOr(MinecraftSignInFailed),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: { accounts: { query: WatchMinecraftAccounts, args: () => ({}) } },
}).make({
	init: () => ({ signingIn: false, failure: null }),
	update: {
		ClickedSignIn: ($) =>
			$.evolve({ signingIn: true }).run(
				SignInToMinecraft.make().pipe(
					Command.match({
						onSuccess: () => Message.SignedIn(),
						onFailure: (failure) => Message.FailedSignIn({ failure }),
					}),
				),
			),
		SignedIn: ($) => $.evolve({ signingIn: false, failure: null }),
		FailedSignIn: ($, { failure }) => $.evolve({ signingIn: false, failure }),
		ClickedSetActive: ($, { id }) => $.run(SetActiveMinecraftAccount.make({ id }).pipe(changed)),
		ClickedRemove: ($, { id }) => $.run(RemoveMinecraftAccount.make({ id }).pipe(changed)),
		ChangedAccounts: ($) => $.model,
		FailedChange: ($, { detail }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: detail,
						type: 'error',
					},
				}),
			),
		HidFailure: ($) => $.evolve({ failure: null }),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const accounts = AsyncResult.isSuccess(h.queries.accounts)
			? [...h.queries.accounts.value].sort((a, b) => a.name.localeCompare(b.name))
			: []
		const active = accounts.find((account) => account.active)
		const errorModal = MinecraftSignInErrorModal(h, {
			props: { failure: model.failure, signingIn: model.signingIn },
			onEmit: {
				Hide: () => Message.HidFailure(),
				SignInAgain: () => Message.ClickedSignIn(),
			},
		})
		const headAndLines = (name: string, detail?: string) =>
			[
				Avatar(h, {
					key: 'active',
					props: {
						size: '36px',
						src:
							active === undefined
								? 'https://launcher-files.modrinth.com/assets/steve_head.png'
								: minecraftHead(active.id),
					},
				}),
				h.span
					.class('flex w-full min-w-0 flex-col items-start')
					.children(
						h.span.class('w-full truncate text-contrast').children(name),
						detail !== undefined &&
							h.span.class('text-xs font-normal text-secondary').children(detail),
					),
			] as const
		if (accounts.length === 0)
			return h.div.class('contents').children(
				h.button
					.attr('type', 'button')
					.disabled(model.signingIn)
					.class(ACCOUNT_ROW, 'disabled:cursor-not-allowed disabled:opacity-50')
					.on('click', Message.ClickedSignIn())
					.children(
						...headAndLines(intl.formatMessage(messages.signInToMinecraft)),
						(model.signingIn ? SpinnerIcon : LogInIcon)(h)
							.class('ml-auto size-5 shrink-0 text-secondary')
							.attr('aria-hidden', 'true'),
					),
				errorModal,
			)
		return h.div.class('contents').children(
			FloatingMenu(h, {
				props: {
					closeOnClick: true,
					class: ACCOUNT_ROW,
					panelClass: 'flex !w-(--anchor-width) flex-col p-2',
				},
				slots: {
					default: [
						...headAndLines(
							active?.name ?? intl.formatMessage(messages.selectAccount),
							intl.formatMessage(messages.minecraftAccount),
						),
						ChevronDownIcon(h)
							.class(
								'ml-auto size-5 shrink-0 text-secondary transition-transform duration-150 group-aria-expanded/account:rotate-180',
							)
							.attr('aria-hidden', 'true'),
					],
					popper: h.div.class('contents').children(
						accounts.map((account) =>
							h.div
								.key(account.id)
								.class('group/row relative flex items-center')
								.children(
									h.button
										.attrs({
											type: 'button',
											'aria-pressed': account.active ? 'true' : 'false',
										})
										.class(ITEM, 'pr-11', account.active ? 'text-contrast' : 'text-primary')
										.pipe((row) =>
											account.active
												? row
												: row.on('click', Message.ClickedSetActive({ id: account.id })),
										)
										.children(
											Avatar(h, {
												key: `head-${account.id}`,
												props: { src: minecraftHead(account.id), size: '24px' },
											}),
											h.span.class('truncate').children(account.name),
										),
									// The check gives way to the remove button while the row is hovered or focused.
									account.active &&
										CheckIcon(h)
											.class(
												'pointer-events-none absolute right-2.5 size-5 text-brand group-focus-within/row:opacity-0 group-hover/row:opacity-0',
											)
											.attr('aria-hidden', 'true'),
									Tooltip(h, {
										key: `remove-${account.id}`,
										text: intl.formatMessage(messages.removeAccount),
										trigger: h.button
											.attrs({
												type: 'button',
												'aria-label': `${intl.formatMessage(messages.removeAccount)} ${account.name}`,
											})
											.class(
												'absolute right-1 flex size-8 cursor-pointer items-center justify-center rounded-lg border-none bg-transparent p-0 text-secondary opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 hover:bg-red hover:text-brand-inverted focus-visible:bg-red focus-visible:text-brand-inverted',
											)
											.on('click', Message.ClickedRemove({ id: account.id }))
											.children(XIcon(h).class('size-5')),
									}),
								),
						),
						h.div.key('divider').attr('role', 'separator').class('my-1 h-px shrink-0 bg-surface-5'),
						h.button
							.key('add-account')
							.attr('type', 'button')
							.disabled(model.signingIn)
							.class(ITEM, 'text-contrast')
							.on('click', Message.ClickedSignIn())
							.children(
								PlusIcon(h).class('size-5 shrink-0 text-primary'),
								intl.formatMessage(messages.addAccount),
							),
					),
				},
			}),
			errorModal,
		)
	},
})

/** The card with its queries and Commands. */
export const MinecraftAccountsCard = MinecraftAccountsCardNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchMinecraftAccounts.layer,
			SignInToMinecraft.layer,
			SetActiveMinecraftAccount.layer,
			RemoveMinecraftAccount.layer,
		),
	),
)
