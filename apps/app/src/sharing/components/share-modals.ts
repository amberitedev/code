import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { IntlFormatted } from '@amberite/ui/components/base/IntlFormatted'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import UserXIcon from '@modrinth/assets/icons/user-x.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { Html } from 'effect/ui/html'

const messages = defineMessages({
	revokeHeader: {
		id: 'instance.settings.sharing.revoke-invite.header',
		defaultMessage: 'Revoke invite',
	},
	revokeWarningHeader: {
		id: 'instance.settings.sharing.revoke-invite.admonition-header',
		defaultMessage: 'This action cannot be undone',
	},
	revokeWarning: {
		id: 'instance.settings.sharing.revoke-invite.admonition-body',
		defaultMessage:
			'The invite link <monospace>{code}</monospace> will stop working immediately. People who already joined will keep access.',
	},
	revokeButton: {
		id: 'instance.settings.sharing.revoke-invite.confirm',
		defaultMessage: 'Revoke invite',
	},
	removeHeader: {
		id: 'app.instance.share.remove-user-modal.header',
		defaultMessage: 'Revoke access',
	},
	removeWarning: {
		id: 'app.instance.share.remove-user-modal.warning-body',
		defaultMessage:
			"If you revoke {username}'s access to this shared instance, you'll need to invite them again before they can receive updates.",
	},
	avatarAlt: {
		id: 'app.instance.share.remove-user-modal.user-avatar-alt',
		defaultMessage: "{username}'s avatar",
	},
	direct: { id: 'servers.play.players.method.direct', defaultMessage: 'Direct invite' },
	link: { id: 'servers.play.players.method.link', defaultMessage: 'Share link' },
	effectsLabel: {
		id: 'app.instance.share.remove-user-modal.effects-label',
		defaultMessage: 'What happens?',
	},
	effectAccess: {
		id: 'app.instance.share.remove-user-modal.effect-access',
		defaultMessage: 'They will no longer receive updates for this shared instance',
	},
	effectInstalledCopy: {
		id: 'app.instance.share.remove-user-modal.effect-installed-copy',
		defaultMessage: 'Any copy they already installed will stay on their device',
	},
	effectInviteAgain: {
		id: 'app.instance.share.remove-user-modal.effect-invite-again',
		defaultMessage: 'You can invite them again later',
	},
	removeButton: {
		id: 'app.instance.share.remove-user-modal.remove-button',
		defaultMessage: 'Revoke access',
	},
	stopSharing: { id: 'sharing.tab.stop-sharing', defaultMessage: 'Stop sharing' },
	stopSharingWarningHeader: {
		id: 'sharing.tab.stop-sharing-header',
		defaultMessage: 'This deletes the share for everyone',
	},
	stopSharingWarning: {
		id: 'sharing.tab.stop-sharing-description',
		defaultMessage:
			'Friends and servers that use this share stop getting its updates, people invited to those servers can no longer install it, and its version history is deleted. Your instance and its files stay as they are.',
	},
	unlinkHeader: { id: 'content.confirm-unlink.header', defaultMessage: 'Unlink modpack' },
	unlinkWarningHeader: {
		id: 'app.instance.share.unlink.header',
		defaultMessage: 'Sharing requires unlinking',
	},
	unlinkWarning: {
		id: 'app.instance.share.unlink.body',
		defaultMessage: 'You must unlink this modpack to share your instance',
	},
	unlinkButton: { id: 'content.confirm-unlink.unlink-button', defaultMessage: 'Unlink' },
})

interface Asks<M> {
	readonly intl: VIntl
	readonly open: boolean
	readonly onHide: M
	readonly onConfirm: M
}

/** Asks before an invite link stops working. */
export const RevokeInviteModal = <M>(
	h: Html.H<M>,
	{ intl, open, code, onHide, onConfirm }: Asks<M> & { readonly code: string },
) => {
	const t = intl.formatMessage
	const warning = IntlFormatted<M>(h, {
		intl,
		messageId: messages.revokeWarning,
		values: { code },
		tags: { monospace: (chunks) => h.code.class('font-mono').children(chunks) },
	})
	return NewModal(h, {
		key: 'revoke-invite',
		props: {
			open,
			header: t(messages.revokeHeader),
			fade: 'danger',
			maxWidth: '500px',
			hasActions: true,
		},
		onEmit: { Hide: () => onHide, AfterHide: () => undefined },
		slots: {
			body: Admonition<M>(h, {
				type: 'critical',
				header: t(messages.revokeWarningHeader),
				children: [warning],
			}),
			actions: h.div
				.class('flex justify-end gap-2')
				.children(
					Button(h, { type: 'outlined' })
						.on('click', onHide)
						.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
					Button(h, { type: 'colored', color: 'red' })
						.on('click', onConfirm)
						.children(XIcon(h).attr('aria-hidden', 'true'), t(messages.revokeButton)),
				),
		},
	})
}

/** Asks before someone loses their access to the share. */
export const RemoveMemberModal = <M>(
	h: Html.H<M>,
	{
		intl,
		open,
		member,
		onHide,
		onConfirm,
	}: Asks<M> & {
		readonly member: {
			readonly username: string
			readonly avatarUrl: string | null
			readonly method: 'direct' | 'link'
		} | null
	},
) => {
	const t = intl.formatMessage
	const username = member?.username ?? ''
	const effects = [messages.effectAccess, messages.effectInstalledCopy, messages.effectInviteAgain]
	return NewModal(h, {
		key: 'remove-member',
		props: { open, header: t(messages.removeHeader), maxWidth: '470px' },
		onEmit: { Hide: () => onHide, AfterHide: () => undefined },
		slots: {
			body: h.div.class('flex flex-col gap-4').children(
				Admonition(h, {
					type: 'warning',
					body: t(messages.removeWarning, { username }),
				}),
				h.div.class('flex min-w-0 items-center gap-2 rounded-xl bg-surface-2 p-3').children(
					Avatar(h, {
						key: 'avatar',
						props: {
							src: member?.avatarUrl ?? null,
							alt: t(messages.avatarAlt, { username }),
							tintBy: username,
							size: '40px',
							circle: true,
							noShadow: true,
						},
					}),
					h.div
						.class('flex min-w-0 flex-1 flex-col gap-0.5')
						.children(
							h.span.class('min-w-0 truncate font-medium text-contrast').children(username),
							h.span
								.class('truncate text-sm text-secondary')
								.children(member !== null && t(messages[member.method])),
						),
				),
				h.div
					.class('flex flex-col gap-2')
					.children(
						h.span.class('font-semibold text-contrast').children(t(messages.effectsLabel)),
						h.ul
							.class('m-0 list-disc pl-6 text-primary')
							.children(
								effects.map((effect) =>
									h.li.key(effect.id).class('leading-6 marker:text-secondary').children(t(effect)),
								),
							),
					),
				h.div
					.class('flex justify-end gap-2 pt-1')
					.children(
						Button(h, { type: 'outlined' })
							.class('!border !border-surface-5')
							.on('click', onHide)
							.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
						Button(h, { type: 'colored', color: 'orange' })
							.on('click', onConfirm)
							.children(UserXIcon(h).attr('aria-hidden', 'true'), t(messages.removeButton)),
					),
			),
		},
	})
}

/** Asks before the owner ends their share for everyone. */
export const StopSharingModal = <M>(h: Html.H<M>, { intl, open, onHide, onConfirm }: Asks<M>) => {
	const t = intl.formatMessage
	return NewModal(h, {
		key: 'stop-sharing',
		props: {
			open,
			header: t(messages.stopSharing),
			fade: 'danger',
			maxWidth: '500px',
			hasActions: true,
		},
		onEmit: { Hide: () => onHide, AfterHide: () => undefined },
		slots: {
			body: Admonition<M>(h, {
				type: 'critical',
				header: t(messages.stopSharingWarningHeader),
				body: t(messages.stopSharingWarning),
			}),
			actions: h.div
				.class('flex justify-end gap-2')
				.children(
					Button(h, { type: 'outlined' })
						.on('click', onHide)
						.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
					Button(h, { type: 'colored', color: 'red' })
						.on('click', onConfirm)
						.children(UnlinkIcon(h).attr('aria-hidden', 'true'), t(messages.stopSharing)),
				),
		},
	})
}

/** Asks before an instance stops following a modpack from a file, which sharing it needs. */
export const UnlinkToShareModal = <M>(h: Html.H<M>, { intl, open, onHide, onConfirm }: Asks<M>) => {
	const t = intl.formatMessage
	return NewModal(h, {
		key: 'unlink-to-share',
		props: {
			open,
			header: t(messages.unlinkHeader),
			fade: 'warning',
			maxWidth: '500px',
			hasActions: true,
		},
		onEmit: { Hide: () => onHide, AfterHide: () => undefined },
		slots: {
			body: Admonition<M>(h, {
				type: 'warning',
				header: t(messages.unlinkWarningHeader),
				body: t(messages.unlinkWarning),
			}),
			actions: h.div
				.class('flex justify-end gap-2')
				.children(
					Button(h, { type: 'outlined' })
						.on('click', onHide)
						.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
					Button(h, { type: 'colored', color: 'orange' })
						.on('click', onConfirm)
						.children(UnlinkIcon(h).attr('aria-hidden', 'true'), t(messages.unlinkButton)),
				),
		},
	})
}
