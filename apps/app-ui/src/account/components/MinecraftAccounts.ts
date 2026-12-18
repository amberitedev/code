import { Desktop } from '@amberite/client-runtime/desktop'
import { WatchMinecraftAccounts } from '@amberite/client-runtime/queries/desktop'
import { MinecraftSignInFailed } from '@amberite/contracts/accounts'
import { Accordion } from '@amberite/effect-ui/components/base/Accordion'
import { Admonition } from '@amberite/effect-ui/components/base/Admonition'
import { Avatar } from '@amberite/effect-ui/components/base/Avatar'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/effect-ui/components/base/buttons/ButtonLink'
import { Tooltip } from '@amberite/effect-ui/components/floating/Tooltip'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { InnerHtml } from '@amberite/effect-ui/directives/html'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import LogInIcon from '@modrinth/assets/icons/log-in.svg?view'
import MessagesSquareIcon from '@modrinth/assets/icons/messages-square.svg?view'
import PlusIcon from '@modrinth/assets/icons/plus.svg?view'
import RadioButtonCheckedIcon from '@modrinth/assets/icons/radio-button-checked.svg?view'
import RadioButtonIcon from '@modrinth/assets/icons/radio-button.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { minecraftAuthErrors } from '../minecraft-sign-in-errors.ts'

const messages = defineMessages({
	notSignedIn: { id: 'minecraft-account.not-signed-in', defaultMessage: 'Not signed in' },
	addAccount: { id: 'minecraft-account.add-account', defaultMessage: 'Add account' },
	removeAccount: { id: 'minecraft-account.remove-account', defaultMessage: 'Remove account' },
	selectAccount: { id: 'minecraft-account.select-account', defaultMessage: 'Select account' },
	minecraftAccount: { id: 'minecraft-account.label', defaultMessage: 'Minecraft account' },
	signInToMinecraft: { id: 'minecraft-account.sign-in', defaultMessage: 'Sign in to Minecraft' },
})

/** A head render of a Minecraft account's skin. */
const minecraftHead = (id: string) => `https://mc-heads.net/avatar/${id}/128`

const asFailure = (error: { readonly message: string }) =>
	new MinecraftSignInFailed({ reason: 'unknown', detail: error.message })

/**
 * Signs in to Minecraft in its own window and plays as the new account. Closing the window is no
 * failure. The sidebar's card, the onboarding checklist and the failure modal each offer it.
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
					Effect.flatMap(({ id }) => desktop.SetActiveMinecraftAccount({ id })),
					Effect.catchTags({
						SignInCanceled: () => Effect.void,
						AccountNotFound: (error) => Effect.fail(asFailure(error)),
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
	{ args: { id: Schema.String } },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ id }) =>
					desktop
						.SetActiveMinecraftAccount({ id })
						.pipe(
							Effect.catch((error) =>
								Effect.logWarning('Could not switch the Minecraft account', error),
							),
						),
		),
	)
}

class RemoveMinecraftAccount extends Command.Service<RemoveMinecraftAccount>()(
	'account/RemoveMinecraftAccount',
	{ args: { id: Schema.String } },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ id }) =>
					desktop
						.RemoveMinecraftAccount({ id })
						.pipe(
							Effect.catch((error) =>
								Effect.logWarning('Could not remove the Minecraft account', error),
							),
						),
		),
	)
}

const ModalMessage = UiSchema.TaggedEnum({ Hid: {}, ClickedSignInAgain: {} })

const MinecraftSignInErrorEvents = UiSchema.TaggedEnum({ Hide: {}, SignInAgain: {} })

/**
 * Why a Minecraft sign-in failed and how to fix it, or, for a failure it cannot name, where to
 * look. The parent owns `failure`: null closes it.
 */
export const MinecraftSignInErrorModal = Html.component({
	name: 'MinecraftSignInErrorModal',
	props: Schema.Struct({ failure: Schema.NullOr(MinecraftSignInFailed) }),
	model: Schema.Null,
	message: ModalMessage,
	events: MinecraftSignInErrorEvents,
	// Admonition reads the translations.
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		Hid: ($) => $.emit(MinecraftSignInErrorEvents.Hide()),
		ClickedSignInAgain: ($) =>
			$.emit(MinecraftSignInErrorEvents.Hide()).emit(MinecraftSignInErrorEvents.SignInAgain()),
	},
	view: (h) => {
		const { failure } = h.props
		const known =
			failure === null || failure.reason === 'unknown' ? null : minecraftAuthErrors[failure.reason]
		return NewModal(h, {
			props: { open: failure !== null, header: 'Sign in failed', maxWidth: '548px' },
			onEmit: { Hide: () => ModalMessage.Hid(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-6').children(
					Admonition(h, {
						type: 'warning',
						body: "We couldn't sign you into your Microsoft account. This may be due to account restrictions or regional limitations.",
					}),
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
					h.div
						.class('flex items-center gap-1')
						.children(
							ButtonLink(h, { href: 'https://support.modrinth.com' })
								.class('flex-1')
								.children(MessagesSquareIcon(h), ' Contact support'),
							Button(h, { type: 'colored', color: 'brand' })
								.class('flex-1')
								.on('click', ModalMessage.ClickedSignInAgain())
								.children(LogInIcon(h), ' Sign in again'),
						),
					failure !== null &&
						h.details
							.class('border-0 border-t border-solid border-surface-5 pt-2')
							.children(
								h.summary
									.class('cursor-pointer py-2 font-extrabold text-contrast')
									.children('Debug information'),
								h.pre
									.class('m-0 rounded-2xl bg-surface-2 p-3 text-xs break-words whitespace-pre-wrap')
									.children(failure.detail || 'No error message.'),
							),
				),
			},
		})
	},
})

const Message = UiSchema.TaggedEnum({
	ClickedSignIn: {},
	EndedSignIn: { failure: Schema.NullOr(MinecraftSignInFailed) },
	ClickedSetActive: { id: Schema.String },
	ClickedRemove: { id: Schema.String },
	HidFailure: {},
})

/**
 * The sidebar's "Playing as" card: the account games launch with, a list to switch or remove
 * accounts, and a way to add one.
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
						onSuccess: () => Message.EndedSignIn({ failure: null }),
						onFailure: (failure) => Message.EndedSignIn({ failure }),
					}),
				),
			),
		EndedSignIn: ($, { failure }) => $.evolve({ signingIn: false, failure }),
		ClickedSetActive: ($, { id }) => $.run(SetActiveMinecraftAccount.make({ id })),
		ClickedRemove: ($, { id }) => $.run(RemoveMinecraftAccount.make({ id })),
		HidFailure: ($) => $.evolve({ failure: null }),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const accounts = AsyncResult.isSuccess(h.queries.accounts)
			? [...h.queries.accounts.value].sort((a, b) => a.name.localeCompare(b.name))
			: []
		const active = accounts.find((account) => account.active)
		const errorModal = MinecraftSignInErrorModal(h, {
			props: { failure: model.failure },
			onEmit: {
				Hide: () => Message.HidFailure(),
				SignInAgain: () => Message.ClickedSignIn(),
			},
		})
		if (accounts.length === 0)
			return h.div
				.class(
					'mt-2 flex flex-col gap-3 rounded-xl border border-solid border-surface-5 bg-button-bg p-3',
				)
				.children(
					h.span.children(intl.formatMessage(messages.notSignedIn)),
					Button(h, { type: 'colored', color: 'brand', disabled: model.signingIn })
						.on('click', Message.ClickedSignIn())
						.children(LogInIcon(h), intl.formatMessage(messages.signInToMinecraft)),
					errorModal,
				)
		return h.div.class('contents').children(
			Accordion(h, {
				props: {
					class:
						'mt-2 w-full overflow-clip rounded-xl border border-solid border-surface-5 bg-button-bg',
					buttonClass: 'button-base w-full cursor-pointer border-0 bg-transparent px-3 py-2',
					hasTitle: true,
				},
				slots: {
					title: h.div.class('flex w-full min-w-0 gap-2').children(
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
						h.div
							.class('flex w-full min-w-0 flex-col items-start')
							.children(
								h.span
									.class('w-full truncate text-left')
									.children(active?.name ?? intl.formatMessage(messages.selectAccount)),
								h.span
									.class('text-xs text-secondary')
									.children(intl.formatMessage(messages.minecraftAccount)),
							),
					),
					body: h.div
						.class('border-0 border-t border-solid border-surface-5 bg-button-bg pt-1 pb-2')
						.children(
							accounts.map((account) =>
								h.div
									.key(account.id)
									.class('flex items-center gap-1')
									.children(
										h.button
											.attrs({
												type: 'button',
												'aria-pressed': account.active ? 'true' : 'false',
											})
											.class(
												'button-base flex min-w-0 shrink grow cursor-pointer items-center gap-2 overflow-clip border-0 bg-transparent p-2',
											)
											.on('click', Message.ClickedSetActive({ id: account.id }))
											.children(
												account.active
													? RadioButtonCheckedIcon(h).class('size-5 shrink-0 text-brand')
													: RadioButtonIcon(h).class('size-5 shrink-0 text-secondary'),
												Avatar(h, {
													key: `head-${account.id}`,
													props: { src: minecraftHead(account.id), size: '24px' },
												}),
												h.p
													.class(
														'm-0 min-w-0 truncate',
														account.active ? 'font-semibold text-contrast' : 'text-primary',
													)
													.children(account.name),
											),
										Tooltip(h, {
											key: `remove-${account.id}`,
											text: intl.formatMessage(messages.removeAccount),
											trigger: h.button
												.attrs({
													type: 'button',
													'aria-label': `${intl.formatMessage(messages.removeAccount)} ${account.name}`,
												})
												.class(
													'mr-2 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border-none bg-button-bg text-primary shadow-(--shadow-key) hover:bg-red hover:text-(--color-accent-contrast)',
												)
												.on('click', Message.ClickedRemove({ id: account.id }))
												.children(TrashIcon(h).class('size-4')),
										}),
									),
							),
							h.div
								.class('flex flex-col gap-2 px-2 pt-2')
								.children(
									Button(h, { disabled: model.signingIn })
										.class('w-full !bg-button-bg !text-primary shadow-(--shadow-key)')
										.on('click', Message.ClickedSignIn())
										.children(PlusIcon(h), intl.formatMessage(messages.addAccount)),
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
