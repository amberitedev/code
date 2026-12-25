import { MinecraftSignInFailed } from '@amberite/contracts/accounts'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import HammerIcon from '@modrinth/assets/icons/hammer.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
	MinecraftSignInErrorModal,
	SignInToMinecraft,
} from '../../account/components/MinecraftAccounts.ts'
import { DebugInformation } from '../../troubleshooting/DebugInformation.ts'
import { ActionFailed, RepairInstance } from '../commands.ts'

const Message = UiSchema.TaggedEnum({
	Hid: {},
	AfterHid: {},
	Closed: {},
	ClickedRepair: { instanceId: Schema.String },
	ClickedSignInAgain: {},
	FailedRepair: { failure: ActionFailed },
	FailedSignIn: { failure: MinecraftSignInFailed },
})

const LaunchErrorModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/**
 * Why a game did not start, with a repair when its loader is missing and a new sign-in when
 * Minecraft refused the account. The parent owns `failure` and clears it on `Closed`.
 */
export const LaunchErrorModalNoDeps = Html.component({
	name: 'LaunchErrorModal',
	props: Schema.Struct({ failure: Schema.NullOr(ActionFailed) }),
	model: Schema.Struct({
		/** The failure that was closed, drawn until it has faded out. */
		dismissed: Schema.NullOr(ActionFailed),
		/** What trying to fix it ran into. */
		next: Schema.NullOr(ActionFailed),
	}),
	message: Message,
	events: LaunchErrorModalEvents,
}).make({
	init: () => ({ dismissed: null, next: null }),
	update: {
		Hid: ($) => $.evolve({ dismissed: () => $.props.failure }),
		AfterHid: ($) => $.evolve({ next: () => null }).emit(LaunchErrorModalEvents.Closed()),
		Closed: ($) => $.evolve({ next: () => null }).emit(LaunchErrorModalEvents.Closed()),
		ClickedRepair: ($, { instanceId }) =>
			$.run(
				RepairInstance.make({ instanceId, force: false }).pipe(
					Command.match({
						onSuccess: () => Message.Hid(),
						onFailure: (failure) => Message.FailedRepair({ failure }),
					}),
				),
			),
		ClickedSignInAgain: ($) =>
			$.run(
				SignInToMinecraft.make().pipe(
					Command.match({
						onSuccess: () => Message.Closed(),
						onFailure: (failure) => Message.FailedSignIn({ failure }),
					}),
				),
			),
		// One that fails after the popup closed would show in the next one.
		FailedRepair: ($, { failure }) =>
			$.props.failure === null ? $.model : $.evolve({ next: () => failure }),
		FailedSignIn: ($, { failure }) =>
			$.props.failure === null
				? $.model
				: $.evolve({
						next: () => new ActionFailed({ reason: failure.detail, problem: failure }),
					}),
	},
	view: (h, { dismissed, next }) => {
		const { failure } = h.props
		const shown = failure === null ? null : (next ?? failure)
		const problem = shown?.problem
		const signIn = problem?._tag === 'MinecraftSignInFailed' ? problem : null
		const noLoader = problem?._tag === 'NoLoaderVersion' ? problem : null
		return h.div.class('contents').children(
			NewModal(h, {
				key: 'error',
				props: {
					open: shown !== null && signIn === null && failure !== dismissed,
					header: noLoader === null ? 'An error occurred' : 'No loader selected',
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.AfterHid() },
				slots: {
					body: h.div.class('flex max-w-[550px] flex-col gap-3').children(
						noLoader === null
							? h.p.key('reason').class('m-0 break-words').children(shown?.reason)
							: h.div
									.key('no-loader')
									.class('flex flex-col gap-3')
									.children(
										h.p
											.class('m-0')
											.children('Amberite failed to find the loader version for this instance.'),
										h.p
											.class('m-0')
											.children(
												'To resolve this, you need to repair the instance. Click the button below to do so.',
											),
										h.div.class('flex items-center justify-center p-2').children(
											Button(h, {
												type: 'colored',
												color: 'brand',
												disabled: h.isRunning(RepairInstance),
											})
												.on('click', Message.ClickedRepair({ instanceId: noLoader.instanceId }))
												.children(HammerIcon(h), 'Repair instance'),
										),
									),
						h.div
							.class('flex items-center gap-2')
							.children(Button(h, {}).on('click', Message.Hid()).children(XIcon(h), 'Close')),
						noLoader !== null &&
							DebugInformation(h, {
								key: 'debug',
								props: { text: noLoader.reason, open: true },
							}),
					),
				},
			}),
			MinecraftSignInErrorModal(h, {
				key: 'sign-in',
				props: { failure: signIn, signingIn: h.isRunning(SignInToMinecraft) },
				onEmit: {
					Hide: () => Message.Closed(),
					SignInAgain: () => Message.ClickedSignInAgain(),
				},
			}),
		)
	},
})

export const LaunchErrorModal = LaunchErrorModalNoDeps.pipe(
	Component.provide(Layer.mergeAll(RepairInstance.layer, SignInToMinecraft.layer)),
)
