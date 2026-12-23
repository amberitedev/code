import { WatchOnboarding } from '@amberite/client-runtime/queries/desktop'
import type { Onboarding } from '@amberite/contracts/host'
import { MinecraftSignInFailed, SignInFailed } from '@amberite/contracts/accounts'
import { Accordion } from '@amberite/ui/components/base/Accordion'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import RadioButtonIcon from '@modrinth/assets/icons/radio-button.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import { KeyValueStore } from 'effect/persistence'
import * as Schema from 'effect/Schema'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { NewInstance, OpenedNewInstance } from '../../shell/new-instance.ts'
import { signInFailedNotification } from '../sign-in-failure.ts'
import { SignIn } from './AccountButton.ts'
import {
	MinecraftAccountsCard,
	MinecraftSignInErrorModal,
	SignInToMinecraft,
} from './MinecraftAccounts.ts'

const messages = defineMessages({
	title: { id: 'onboarding-checklist.title', defaultMessage: 'Getting started' },
	dismiss: { id: 'onboarding-checklist.dismiss', defaultMessage: 'Dismiss' },
	createInstance: {
		id: 'onboarding-checklist.create-instance',
		defaultMessage: 'Create first instance',
	},
	loginMinecraft: {
		id: 'onboarding-checklist.login-minecraft',
		defaultMessage: 'Sign in to Minecraft',
	},
	loginModrinth: {
		id: 'onboarding-checklist.login-modrinth',
		defaultMessage: 'Sign in to Modrinth',
	},
	playingAs: { id: 'app.sidebar.playing-as', defaultMessage: 'Playing as' },
})

const DismissedTag = Query.Tag('onboarding/dismissed')
const STORAGE_KEY = 'onboarding-checklist-dismissed'

const dismissedStore = Effect.map(KeyValueStore.KeyValueStore, (store) =>
	KeyValueStore.toSchemaStore(store, Schema.Boolean),
)

/**
 * Whether the Getting started checklist was dismissed. Local to this install; the checklist still
 * completes in the background.
 */
export class ChecklistDismissed extends Query.Service<ChecklistDismissed>()(
	'onboarding/ChecklistDismissed',
	{ success: Schema.Boolean, tags: [DismissedTag], staleTime: 'Infinity' },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			dismissedStore,
			(store) => () =>
				store.get(STORAGE_KEY).pipe(
					Effect.map(Option.getOrElse(() => false)),
					Effect.orElseSucceed(() => false),
				),
		),
	)
}

/** Dismisses the checklist, or brings it back. */
export class SetChecklistDismissed extends Command.Service<SetChecklistDismissed>()(
	'onboarding/SetChecklistDismissed',
	{ args: { dismissed: Schema.Boolean }, invalidates: () => [DismissedTag] },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			dismissedStore,
			(store) =>
				({ dismissed }) =>
					store.set(STORAGE_KEY, dismissed).pipe(
						Effect.tapError((cause) => Effect.logError('Could not keep the checklist', cause)),
						Effect.ignore,
					),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	ClickedCreateInstance: {},
	ClickedSignInToMinecraft: {},
	ClickedSignIn: {},
	ClickedDismiss: {},
	EndedMinecraftSignIn: { failure: Schema.NullOr(MinecraftSignInFailed) },
	HidFailure: {},
	FailedSignIn: { failure: SignInFailed },
	Ignored: {},
})

const steps = (onboarding: Onboarding) =>
	[
		{
			id: 'create-instance',
			label: messages.createInstance,
			complete: onboarding.createdInstance,
			click: Message.ClickedCreateInstance(),
		},
		{
			id: 'login-minecraft',
			label: messages.loginMinecraft,
			complete: onboarding.signedIntoMinecraft,
			click: Message.ClickedSignInToMinecraft(),
		},
		{
			id: 'login-modrinth',
			label: messages.loginModrinth,
			complete: onboarding.signedIntoAccount,
			click: Message.ClickedSignIn(),
		},
	] as const

/**
 * The sidebar's top: the Getting started checklist while a new user has steps left, and "Playing
 * as" with the Minecraft accounts once they signed in to Minecraft, which a page's own sidebar
 * content replaces.
 */
export const OnboardingSidebarNoDeps = Html.component({
	name: 'OnboardingSidebar',
	/** The checklist is open on the Library page and folds away on the others. */
	props: Schema.Struct({ onLibrary: Schema.Boolean }),
	model: Schema.Struct({ failure: Schema.NullOr(MinecraftSignInFailed) }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		onboarding: { query: WatchOnboarding, args: () => ({}) },
		dismissed: { query: ChecklistDismissed, args: () => ({}) },
	},
}).make({
	init: () => ({ failure: null }),
	update: {
		ClickedCreateInstance: ($) => $.send(NewInstance, OpenedNewInstance({ tab: 'setup-type' })),
		ClickedSignInToMinecraft: ($) =>
			$.run(
				SignInToMinecraft.make().pipe(
					Command.match({
						onSuccess: () => Message.EndedMinecraftSignIn({ failure: null }),
						onFailure: (failure) => Message.EndedMinecraftSignIn({ failure }),
					}),
				),
			),
		EndedMinecraftSignIn: ($, { failure }) => $.evolve({ failure }),
		ClickedSignIn: ($) =>
			$.run(
				SignIn.make({ flow: 'signIn', addAccount: false }).pipe(
					Command.match({
						onSuccess: () => Message.Ignored(),
						onFailure: (failure) => Message.FailedSignIn({ failure }),
					}),
				),
			),
		FailedSignIn: ($, { failure }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: signInFailedNotification($.reads.intl, failure),
				}),
			),
		ClickedDismiss: ($) => $.run(SetChecklistDismissed.make({ dismissed: true })),
		HidFailure: ($) => $.evolve({ failure: null }),
		Ignored: ($) => $.model,
	},
	view: (h, model) => {
		if (!AsyncResult.isSuccess(h.queries.onboarding)) return h.div.class('contents')
		const onboarding = h.queries.onboarding.value
		const intl = h.reads.intl
		const dismissed = !AsyncResult.isSuccess(h.queries.dismissed) || h.queries.dismissed.value
		return h.div.class('contents').children(
			onboarding.showChecklist &&
				!dismissed &&
				h.div
					.key('checklist')
					.class(
						'relative border-0 border-b-[1px] border-solid border-(--brand-gradient-border) px-3 py-4',
					)
					.children(
						Accordion(h, {
							props: {
								openByDefault: h.props.onLibrary,
								hasTitle: true,
								class: 'card-shadow w-full overflow-hidden rounded-2xl text-base',
								// The bottom corners round once the body has folded away, 300ms after the click.
								buttonClass:
									'flex w-full cursor-pointer items-center justify-between rounded-t-2xl border border-solid border-button-border bg-button-bg p-3 text-left text-contrast transition-[filter] hover:brightness-110 aria-[expanded=false]:rounded-b-2xl aria-[expanded=false]:[transition:filter_150ms,border-radius_0s_300ms]',
								contentClass:
									'flex flex-col gap-2 rounded-b-2xl border border-t-0 border-solid border-surface-5 bg-button-bg p-3',
							},
							slots: {
								title: h.span
									.class('pl-7 leading-6 font-semibold')
									.children(intl.formatMessage(messages.title)),
								body: h.div.class('contents').children(
									steps(onboarding).map((step) =>
										h.button
											.key(step.id)
											.attr('type', 'button')
											.disabled(step.complete)
											.class(
												'flex h-10 w-full items-center gap-2 rounded-xl border border-solid border-button-border bg-button-bg px-4 py-2.5 text-left text-primary shadow-[0_1px_0.5px_rgb(0_0_0_/_12%)] transition-[filter]',
												step.complete
													? '!cursor-default opacity-50'
													: 'cursor-pointer hover:brightness-110 active:brightness-90',
											)
											.on('click', step.click)
											.children(
												step.complete
													? h.span
															.class(
																'relative left-px mr-0.5 flex size-[18px] items-center justify-center rounded-full border-2 border-solid border-green bg-bg-green',
															)
															.children(CheckIcon(h).class('size-3 text-green [stroke-width:3]'))
													: RadioButtonIcon(h).class('size-5 shrink-0'),
												h.span
													.class(
														'min-w-0 truncate leading-5 font-medium',
														step.complete && 'text-secondary line-through',
													)
													.children(intl.formatMessage(step.label)),
											),
									),
								),
							},
						}),
						Tooltip(h, {
							text: intl.formatMessage(messages.dismiss),
							trigger: h.button
								.attrs({ type: 'button', 'aria-label': intl.formatMessage(messages.dismiss) })
								.class(
									'absolute top-[1.8125rem] left-[1.3125rem] flex size-6 cursor-pointer items-center justify-center rounded-md border-none bg-transparent p-0 text-secondary hover:text-contrast',
								)
								.on('click', Message.ClickedDismiss())
								.children(XIcon(h).class('size-4')),
						}),
					),
			onboarding.signedIntoMinecraft &&
				h.div
					.key('playing-as')
					.class('sidebar-default-content pt-1')
					.children(
						h.div
							.class('px-4 py-2')
							.children(
								h.div
									.class('mb-2 flex h-6 items-center')
									.children(
										h.h3
											.class('m-0 min-w-0 truncate text-base font-semibold text-contrast')
											.children(intl.formatMessage(messages.playingAs)),
									),
								MinecraftAccountsCard(h, {}),
							),
						h.div
							.class('mx-4 my-2 border-0 border-t border-solid border-surface-5')
							.attr('aria-hidden', 'true'),
					),
			MinecraftSignInErrorModal(h, {
				props: { failure: model.failure },
				onEmit: {
					Hide: () => Message.HidFailure(),
					SignInAgain: () => Message.ClickedSignInToMinecraft(),
				},
			}),
		)
	},
})

/** The sidebar's top with its queries and Commands. */
export const OnboardingSidebar = OnboardingSidebarNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WatchOnboarding.layer,
			ChecklistDismissed.layer,
			SetChecklistDismissed.layer,
			SignInToMinecraft.layer,
			SignIn.layer,
		),
	),
)
