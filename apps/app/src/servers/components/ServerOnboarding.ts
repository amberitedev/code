import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import GlobeIcon from '@modrinth/assets/icons/globe.svg?view'
import PackageIcon from '@modrinth/assets/icons/package.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import UsersIcon from '@modrinth/assets/icons/users.svg?view'
import type { Html } from 'effect/ui/html'

const messages = defineMessages({
	title: { id: 'servers.setup.onboarding.amberite-title', defaultMessage: 'Welcome to Amberite' },
	description: {
		id: 'servers.setup.onboarding.welcome.description',
		defaultMessage: "Your server is ready. Here's what you need to do to start playing!",
	},
	steps: {
		id: 'servers.setup.onboarding.steps.heading',
		defaultMessage: 'Setup your server (~2mins)',
	},
	setUp: {
		id: 'servers.setup.onboarding.setup-server.button',
		defaultMessage: 'Setup server',
	},
	choose: {
		id: 'servers.setup.onboarding.step.choose.title',
		defaultMessage: 'Choose what to play',
	},
	chooseDescription: {
		id: 'servers.setup.onboarding.step.choose.description',
		defaultMessage:
			'Pick your favorite modpack from Modrinth, or choose a loader and add the mods you want.',
	},
	world: {
		id: 'servers.setup.onboarding.step.configure-world.title',
		defaultMessage: 'Configure your world',
	},
	worldDescription: {
		id: 'servers.setup.onboarding.step.configure-world.description',
		defaultMessage:
			'Set up your world just like singleplayer. Choose your gamemode and world seed.',
	},
	invite: {
		id: 'servers.setup.onboarding.step.invite-friends.title',
		defaultMessage: 'Invite your friends',
	},
	inviteDescription: {
		id: 'servers.setup.onboarding.invite-friends-amberite',
		defaultMessage:
			'Invite friends to your server with a link and let them join in one click from Amberite.',
	},
})

const STEPS = [
	{ icon: PackageIcon, title: messages.choose, description: messages.chooseDescription },
	{ icon: GlobeIcon, title: messages.world, description: messages.worldDescription },
	{ icon: UsersIcon, title: messages.invite, description: messages.inviteDescription },
]

/** What a server with nothing installed shows in place of its tabs. */
export const ServerOnboarding = <M>(
	h: Html.H<M>,
	{
		intl,
		isOwner,
		onSetUp,
	}: { readonly intl: VIntl; readonly isOwner: boolean; readonly onSetUp: M },
) => {
	const t = intl.formatMessage
	return h.div
		.class('mx-auto flex w-fit max-w-[500px] shrink-0 flex-col items-start gap-4')
		.children(
			h.div
				.class('flex w-full flex-col gap-2')
				.children(
					h.h2.class('m-0 text-2xl font-semibold text-contrast').children(t(messages.title)),
					h.p.class('m-0 text-base text-secondary').children(t(messages.description)),
				),
			h.div.class('flex flex-col gap-4').children(
				h.span.class('text-base font-medium text-secondary').children(t(messages.steps)),
				h.div.class('card-surface rounded-[20px] p-5').children(
					h.div.class('flex flex-col').children(
						STEPS.map(({ icon, title, description }, index) => {
							const last = index === STEPS.length - 1
							return h.div
								.key(title.id)
								.class('flex gap-3')
								.children(
									h.div
										.class('flex w-10 shrink-0 flex-col items-center')
										.children(
											h.div
												.class(
													'flex size-10 items-center justify-center rounded-full border border-solid border-surface-5 bg-surface-4',
												)
												.children(icon(h).attr('aria-hidden', 'true').class('size-6')),
											!last && h.div.class('my-2 w-0.5 flex-1 rounded-full bg-surface-5'),
										),
									h.div
										.class('flex flex-col gap-1 pt-2', !last && 'pb-4')
										.children(
											h.span
												.class('text-base font-semibold text-contrast')
												.children(`${index + 1}. ${t(title)}`),
											h.span.class('text-base text-secondary').children(t(description)),
										),
								)
						}),
					),
				),
			),
			h.div.class('w-full').children(
				Tooltip(h, {
					key: 'set-up',
					text: isOwner ? undefined : t(commonMessages.noPermissionAction),
					trigger: Button(h, { type: 'colored', color: 'brand', size: 'xl', disabled: !isOwner })
						.class('ml-auto')
						.on('click', onSetUp)
						.children(t(messages.setUp), RightArrowIcon(h).attr('aria-hidden', 'true')),
				}),
			),
		)
}
