import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/ui/components/base/buttons/ButtonLink'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import MessagesSquareIcon from '@modrinth/assets/icons/messages-square.svg?view'
import { MinecraftSignIn, MinecraftSignInFailed } from '@amberite/contracts/accounts'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import {
	MinecraftSignInErrorModal,
	SignInToMinecraft,
} from '../../account/components/MinecraftAccounts.ts'
import { AccountWindows, AskedAlsoYours } from '../../account/windows.ts'
import MicrosoftLogo from '../assets/microsoft.svg?view'
import steveImage from '../assets/steve-look-up-left.webp'

const messages = defineMessages({
	header: { id: 'minecraft-required.header', defaultMessage: 'Minecraft required' },
	descriptionHeader: {
		id: 'minecraft-required.description-header',
		defaultMessage: 'Sign in to a Microsoft account',
	},
	description: {
		id: 'minecraft-required.description',
		defaultMessage:
			'You need a Microsoft account that owns Minecraft before you can launch and play.',
	},
	getSupport: { id: 'minecraft-required.get-support', defaultMessage: 'Get support' },
	signIn: { id: 'minecraft-required.sign-in', defaultMessage: 'Sign in to Microsoft' },
	dontHaveAccount: {
		id: 'minecraft-required.dont-have-account',
		defaultMessage: 'Don’t have an account?',
	},
	getMinecraft: { id: 'minecraft-required.get-minecraft', defaultMessage: 'Get Minecraft' },
})

const MinecraftRequiredModalEvents = UiSchema.TaggedEnum({ Closed: {} })

const Message = UiSchema.TaggedEnum({
	RequestedHide: {},
	ClickedSignIn: {},
	SignedIn: { signedIn: Schema.NullOr(MinecraftSignIn) },
	FailedSignIn: { failure: MinecraftSignInFailed },
	HidFailure: {},
})

/**
 * Shown when a launch finds no Minecraft account: why it needs one, where to get one, and the
 * sign-in. Signing in closes it.
 */
const MinecraftRequiredModalNoDeps = Html.component({
	name: 'MinecraftRequiredModal',
	props: Schema.Struct({ open: Schema.Boolean }),
	model: Schema.Struct({ failure: Schema.NullOr(MinecraftSignInFailed) }),
	message: Message,
	events: MinecraftRequiredModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ failure: null }),
	update: {
		RequestedHide: ($) => $.emit(MinecraftRequiredModalEvents.Closed()),
		ClickedSignIn: ($) =>
			$.run(
				SignInToMinecraft.make().pipe(
					Command.match({
						onSuccess: (signedIn) => Message.SignedIn({ signedIn }),
						onFailure: (failure) => Message.FailedSignIn({ failure }),
					}),
				),
			),
		SignedIn: ($, { signedIn }) => {
			const ended = $.emit(MinecraftRequiredModalEvents.Closed())
			return signedIn?.askAboutOthers
				? ended.send(AccountWindows, AskedAlsoYours({ minecraftId: signedIn.minecraftId }))
				: ended
		},
		FailedSignIn: ($, { failure }) => $.evolve({ failure }),
		HidFailure: ($) => $.evolve({ failure: null }),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		return h.div.class('contents').children(
			NewModal(h, {
				props: {
					open: h.props.open,
					header: intl.formatMessage(messages.header),
					maxWidth: '544px',
					noPadding: true,
				},
				onEmit: { Hide: () => Message.RequestedHide(), AfterHide: () => undefined },
				slots: {
					body: h.div.children(
						h.div
							.class('grid h-[154px] grid-cols-[1fr_auto] gap-2.5 px-7 pt-4 pr-9 pb-1')
							.children(
								h.div
									.class('mt-5 flex h-min flex-col items-start justify-center gap-2.5')
									.children(
										h.div
											.class('text-xl font-semibold text-contrast')
											.children(intl.formatMessage(messages.descriptionHeader)),
										h.div
											.class('leading-6 text-secondary')
											.children(intl.formatMessage(messages.description)),
									),
								h.div
									.class('relative mx-3 h-full w-[96px] overflow-hidden')
									.children(
										h.div
											.class('absolute top-0 left-0 z-0 flex w-full grow-0 flex-col items-end p-0')
											.children(h.img.attrs({ src: steveImage, alt: '' }).class('self-stretch')),
										h.div.class(
											'absolute bottom-0 left-0 z-10 h-6 w-[120px] shrink-0 grow-0 bg-[linear-gradient(180deg,rgba(39,41,46,0)_0%,#27292E_80%,#27292E_100%)]',
										),
									),
							),
						h.div.class('flex flex-col gap-6 px-6 pb-6').children(
							h.div.class('grid grid-cols-2 gap-2').children(
								ButtonLink(h, { href: 'https://support.modrinth.com', target: '_blank' })
									.on('click', Message.RequestedHide())
									.children(MessagesSquareIcon(h), intl.formatMessage(messages.getSupport)),
								Button(h, {
									type: 'colored',
									color: 'brand',
									loading: h.isRunning(SignInToMinecraft),
								})
									.on('click', Message.ClickedSignIn())
									.children(
										MicrosoftLogo(h).attr('aria-hidden', 'true'),
										intl.formatMessage(messages.signIn),
									),
							),
							h.p.class('m-0 text-center text-sm text-secondary').children(
								intl.formatMessage(messages.dontHaveAccount),
								' ',
								h.a
									.class('font-medium text-blue hover:underline')
									.attrs({
										href: 'https://www.minecraft.net/en-us/store/minecraft-java-bedrock-edition-pc',
										target: '_blank',
									})
									.children(intl.formatMessage(messages.getMinecraft)),
							),
						),
					),
				},
			}),
			MinecraftSignInErrorModal(h, {
				props: { failure: model.failure },
				onEmit: {
					Hide: () => Message.HidFailure(),
					SignInAgain: () => Message.ClickedSignIn(),
				},
			}),
		)
	},
})

export const MinecraftRequiredModal = MinecraftRequiredModalNoDeps.pipe(
	Component.provide(SignInToMinecraft.layer),
)
