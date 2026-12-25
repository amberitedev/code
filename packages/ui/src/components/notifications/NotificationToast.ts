import './NotificationToast.css'

import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntl } from '../../composables/i18n.ts'
import { Avatar } from '../base/Avatar.ts'
import { Button } from '../base/buttons/Button.ts'
import { IconButton } from '../base/buttons/IconButton.ts'
import { IntlFormatted } from '../base/IntlFormatted.ts'
import { Tooltip } from '../floating/Tooltip.ts'

const messages = defineMessages({
	instanceInvite: {
		id: 'notifications.instance-invite.body',
		defaultMessage: '<actor>{actor}</actor> invited you to <entity>{entity}</entity> instance.',
	},
	dismissNotification: { id: 'notifications.dismiss', defaultMessage: 'Dismiss notification' },
	review: { id: 'notifications.invite.review', defaultMessage: 'Review' },
	decline: { id: 'notifications.invite.decline', defaultMessage: 'Decline' },
	someone: { id: 'notifications.actor.unknown', defaultMessage: 'Someone' },
	launchGame: { id: 'notifications.instance-ready.launch-game', defaultMessage: 'Launch game' },
	instance: { id: 'notifications.instance-ready.open-instance', defaultMessage: 'Instance' },
	installedReady: {
		id: 'notifications.instance-ready.status',
		defaultMessage: 'Installed and ready to play.',
	},
})

const Frame = <M>(h: Html.H<M>) =>
	h.div.class(
		'relative min-w-full overflow-hidden rounded-[20px] border border-solid border-surface-5 bg-surface-3 p-4 shadow-[0px_4px_8px_0px_rgba(0,0,0,0.1),0px_1px_3px_0px_rgba(0,0,0,0.2)]',
	)

const Dismiss = <M>(h: Html.H<M>, intl: VIntl, onDismiss: M) =>
	IconButton(h, {
		type: 'quiet',
		size: 'sm',
		label: intl.formatMessage(messages.dismissNotification),
	})
		.class('-m-1.5')
		.on('click', onDismiss)
		.children(XIcon(h))

/** Who invited you to which shared instance. `inviter` null is an invite that doesn't say. */
export const InstanceInviteToast = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		intl,
		inviter,
		name,
		icon,
		onReview,
		onDecline,
		onDismiss,
	}: {
		readonly key: string
		readonly intl: VIntl
		readonly inviter: { readonly name: string; readonly avatarUrl: string | null } | null
		readonly name: string
		/** The instance's 28px picture. */
		readonly icon: View.Content<M, R>
		readonly onReview: M
		readonly onDecline: M
		readonly onDismiss: M
	},
) => {
	const t = intl.formatMessage
	const actor = inviter?.name ?? t(messages.someone)
	return Frame(h).children(
		h.div.class('flex w-full items-start gap-3').children(
			Avatar(h, {
				key: `inviter:${key}`,
				props: {
					src: inviter?.avatarUrl ?? null,
					alt: actor,
					tintBy: actor,
					size: '44px',
					circle: true,
					noShadow: true,
					class: 'border border-solid border-surface-5',
				},
			}),
			h.div.class('flex min-w-0 flex-1 flex-col gap-2.5').children(
				h.div.class('flex w-full items-start gap-1').children(
					h.p
						.class('m-0 min-w-0 flex-1 break-words text-lg font-normal leading-6 text-contrast/85')
						.children(
							IntlFormatted<M, R>(h, {
								intl,
								messageId: messages.instanceInvite,
								values: { actor, entity: name },
								tags: {
									actor: (chunks) =>
										h.span.class('font-semibold text-contrast').children(...chunks),
									entity: (chunks) =>
										h.span.children(
											icon,
											h.span.class('ml-1 font-semibold text-contrast').children(...chunks),
										),
								},
							}),
						),
					Dismiss(h, intl, onDismiss),
				),
				h.div
					.class('flex items-center gap-2')
					.children(
						Button(h, { type: 'colored', color: 'brand' })
							.on('click', onReview)
							.children(EyeIcon(h), t(messages.review)),
						Button(h, { type: 'outlined' })
							.on('click', onDecline)
							.children(XIcon(h), t(messages.decline)),
					),
			),
		),
	)
}

/** A line of text that shows whole on hover when it is cut off. */
const Line = <M>(h: Html.H<M>, key: string, text: string) =>
	Tooltip(h, {
		key: `${key}:${text}`,
		text,
		truncated: true,
		trigger: h.a.class('block truncate text-inherit').children(text),
	})

const nameClass =
	'col-start-1 col-end-3 row-start-1 m-0 min-w-0 pr-9 text-lg font-semibold leading-6 text-contrast'
const lineClass = 'm-0 min-w-0 flex-1 font-normal leading-tight text-contrast/85'

/** An instance that finished installing, to start or look at. */
export const InstanceReadyToast = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		intl,
		icon,
		name,
		onLaunch,
		onOpenInstance,
		onDismiss,
	}: {
		readonly key: string
		readonly intl: VIntl
		/** The 44px picture. */
		readonly icon: View.Content<M, R>
		readonly name: string
		readonly onLaunch: M
		readonly onOpenInstance: M
		readonly onDismiss: M
	},
) => {
	const t = intl.formatMessage
	const status = t(messages.installedReady)
	return Frame(h).children(
		h.div
			.class('flex w-full items-start gap-3')
			.children(
				icon,
				h.div
					.class('notification-toast-main-grid min-w-0 flex-1 text-base leading-5')
					.children(
						h.p.class(nameClass).children(Line(h, `name:${key}`, name)),
						h.div
							.class('col-start-2 row-start-1 justify-self-end')
							.children(Dismiss(h, intl, onDismiss)),
						h.div
							.class('col-start-1 col-end-3 row-start-2 flex min-w-0 items-center')
							.children(h.p.class(lineClass).children(Line(h, `status:${key}`, status))),
						h.div
							.class('col-start-1 col-end-3 row-start-3 mt-2 flex min-w-0 items-center gap-2')
							.children(
								Button(h, { type: 'colored', color: 'brand' })
									.on('click', onLaunch)
									.children(t(messages.launchGame)),
								Button(h, { type: 'outlined' })
									.on('click', onOpenInstance)
									.children(t(messages.instance)),
							),
					),
			),
	)
}

/** Something running that has a name and how far it is, with a bar along the bottom. */
export const DownloadToast = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		intl,
		icon,
		name,
		text,
		progress,
		progressLabel,
		onDismiss,
	}: {
		readonly key: string
		readonly intl: VIntl
		/** The 44px picture. */
		readonly icon: View.Content<M, R>
		readonly name: string
		readonly text: string
		/** From 0 to 1, null while that is unknown. */
		readonly progress: number | null
		readonly progressLabel: string
		readonly onDismiss: M
	},
) => {
	const percent = progress === null ? null : Math.round(progress * 100)
	return Frame(h).children(
		h.div
			.class('flex w-full items-start gap-3')
			.children(
				icon,
				h.div
					.class('notification-toast-main-grid min-w-0 flex-1 text-base leading-5')
					.children(
						h.p.class(nameClass).children(Line(h, `name:${key}`, name)),
						h.div
							.class('col-start-2 row-start-1 justify-self-end')
							.children(Dismiss(h, intl, onDismiss)),
						h.div
							.class(
								'col-start-1 col-end-3 row-start-2 flex min-w-0 items-center justify-between gap-0.5',
							)
							.children(
								h.p.class(lineClass).children(Line(h, `text:${key}`, text)),
								percent !== null &&
									h.div
										.class(
											'flex-none whitespace-nowrap text-right text-xs text-secondary tabular-nums',
										)
										.children(progressLabel),
							),
					),
			),
		h.div
			.class('notification-bottom-progress-track absolute inset-x-0 bottom-0 h-1 overflow-hidden')
			.attrs({ role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' })
			.attr('aria-label', name)
			.attr('aria-valuenow', percent === null ? undefined : `${percent}`)
			.children(
				h.div
					.class(
						'h-full bg-brand transition-[left,width] duration-200 ease-in-out',
						percent === null && 'opacity-50',
					)
					.style({ width: `${percent ?? 100}%` }),
			),
	)
}
