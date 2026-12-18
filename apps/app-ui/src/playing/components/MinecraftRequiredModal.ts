import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { ButtonLink } from '@amberite/effect-ui/components/base/buttons/ButtonLink'
import { NewModal } from '@amberite/effect-ui/components/modal/NewModal'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import MessagesSquareIcon from '@modrinth/assets/icons/messages-square.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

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

const Message = UiSchema.TaggedEnum({ RequestedHide: {} })

/** Shown when a launch finds no Minecraft account: why it needs one, and where to get one. */
export const MinecraftRequiredModal = Html.component({
	name: 'MinecraftRequiredModal',
	props: Schema.Struct({ open: Schema.Boolean }),
	model: Schema.Null,
	message: Message,
	events: MinecraftRequiredModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: { RequestedHide: ($) => $.emit(MinecraftRequiredModalEvents.Closed()) },
	view: (h) => {
		const intl = h.reads.intl
		return NewModal(h, {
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
							ButtonLink(h, { href: 'https://support.modrinth.com', target: '_blank' }).children(
								MessagesSquareIcon(h),
								intl.formatMessage(messages.getSupport),
							),
							// PORT: Account's Microsoft sign-in runs here, then closes the modal.
							Button(h, { type: 'colored', color: 'brand', disabled: true }).children(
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
		})
	},
})
