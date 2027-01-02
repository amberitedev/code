import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { HoverTip } from '@amberite/ui/components/floating/HoverTip'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { Html } from 'effect/ui/html'

import { type ContentEntry, environmentOf, isPlayerOnly } from '../content.ts'
import type { SideQuestion } from '../message.ts'
import type { ContentSide, Sides } from '../sides.ts'

const messages = defineMessages({
	enabledFor: { id: 'content.enabled-for.label', defaultMessage: 'Enabled for' },
	description: {
		id: 'hosting.content.enabled-for.description',
		defaultMessage:
			'Choose where this content goes. Installed on your server, or included in the instance players download.',
	},
	server: { id: 'content.enabled-for.server', defaultMessage: 'Server' },
	player: { id: 'content.enabled-for.player', defaultMessage: 'Player' },
	serverOnly: { id: 'content.enabled-for.server-only', defaultMessage: 'Server only' },
	playerOnly: { id: 'content.enabled-for.player-only', defaultMessage: 'Player only' },
	serverTooltip: {
		id: 'content.enabled-for.server-tooltip',
		defaultMessage: 'Install this content on your server.',
	},
	playerTooltip: {
		id: 'content.enabled-for.player-tooltip',
		defaultMessage: 'Include this content in the shared instance or .mrpack that players download.',
	},
	enableServer: {
		id: 'content.confirm-environment.server-title',
		defaultMessage: 'Enable for your server?',
	},
	enablePlayer: {
		id: 'content.confirm-environment.player-title',
		defaultMessage: 'Enable for players?',
	},
	disableServer: {
		id: 'content.confirm-environment.disable-server-title',
		defaultMessage: 'Disable for your server?',
	},
	disablePlayer: {
		id: 'content.confirm-environment.disable-player-title',
		defaultMessage: 'Disable for players?',
	},
	incompatible: {
		id: 'content.confirm-environment.admonition-title',
		defaultMessage: 'This content may be incompatible',
	},
	required: {
		id: 'content.confirm-environment.required-admonition-title',
		defaultMessage: 'This content is required here',
	},
	performance: {
		id: 'content.confirm-environment.performance-admonition-title',
		defaultMessage: 'Performance warning',
	},
	performanceBody: {
		id: 'content.confirm-environment.distant-horizons-server-body',
		defaultMessage:
			"Distant Horizons can significantly increase CPU usage on your server and cause lag. It's recommended to only keep it enabled on the player side.",
	},
	enableServerBody: {
		id: 'content.confirm-environment.server-body',
		defaultMessage:
			'{project} isn’t intended to run on a server. Enabling it could cause errors or prevent your server from starting.',
	},
	enablePlayerBody: {
		id: 'content.confirm-environment.player-body',
		defaultMessage:
			'{project} isn’t intended to run on players’ clients. Enabling it could cause errors or prevent their game from starting.',
	},
	disableServerBody: {
		id: 'content.confirm-environment.disable-server-body',
		defaultMessage:
			'{project} is required on the server. Disabling it may prevent your server from working correctly.',
	},
	disablePlayerBody: {
		id: 'content.confirm-environment.disable-player-body',
		defaultMessage:
			'{project} is required on players’ clients. Disabling it may prevent players from using this content correctly.',
	},
})

/** The header of the column `EnabledFor` fills, which a narrow table leaves out. */
export const EnabledForHeader = <M>(h: Html.H<M>, intl: VIntl) =>
	h.div
		.attr('role', 'columnheader')
		.class(
			'hidden min-w-0 items-center gap-1.5 whitespace-nowrap font-semibold text-secondary @[596px]:flex',
		)
		.children(
			h.span.children(intl.formatMessage(messages.enabledFor)),
			HoverTip(h, {
				key: 'enabled-for',
				text: intl.formatMessage(messages.description),
				trigger: h.span
					.class('inline-flex size-4 cursor-help items-center justify-center')
					.children(InfoIcon(h).attr('aria-hidden', 'true').class('size-4')),
			}),
		)

/** Says that only the servers or only the players of an instance use a file, and nothing when both do. */
export const OnlyFor = <M>(
	h: Html.H<M>,
	{ intl, entry }: { readonly intl: VIntl; readonly entry: ContentEntry },
) => {
	const environment = isPlayerOnly(entry) ? 'client' : environmentOf(entry)
	if (environment !== 'client' && environment !== 'server') return null
	return h.span
		.class(
			'inline-flex h-8 items-center whitespace-nowrap rounded-lg border border-solid border-surface-5 px-3 text-sm font-medium text-primary',
		)
		.children(
			intl.formatMessage(environment === 'client' ? messages.playerOnly : messages.serverOnly),
		)
}

/** Turns a server's file on or off for the server and for its players. */
export const EnabledFor = <M>(
	h: Html.H<M>,
	{
		key,
		intl,
		sides,
		refused,
		onChange,
	}: {
		readonly key: string
		readonly intl: VIntl
		readonly sides: Sides
		/** Why neither side can change now; an empty text when there is nothing to say. */
		readonly refused: string | undefined
		readonly onChange: (side: ContentSide, enabled: boolean) => M
	},
) => {
	const t = intl.formatMessage
	const toggle = (side: ContentSide) => {
		const on = sides[side]
		const locked = sides.locked?.side === side ? t(sides.locked.reason) : undefined
		const disabled = refused !== undefined || locked !== undefined
		return Tooltip(h, {
			key: `${side}:${key}`,
			text:
				(refused || locked) ??
				t(side === 'server' ? messages.serverTooltip : messages.playerTooltip),
			class: 'max-w-80 !leading-snug',
			trigger: h.button
				.attrs({
					type: 'button',
					'aria-pressed': on ? 'true' : 'false',
					'aria-disabled': disabled ? 'true' : 'false',
				})
				.class(
					'flex h-8 items-center rounded-lg border border-solid px-3 text-sm font-medium transition-[background-color,border-color,color,opacity,transform] duration-100 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-shadow',
					on
						? 'border-transparent bg-button-bgSelected text-button-textSelected'
						: 'border-surface-5 bg-transparent text-primary hover:bg-surface-3',
					disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer active:scale-[0.97]',
				)
				.on('click', () => (disabled ? undefined : onChange(side, !on)))
				.children(t(messages[side])),
		})
	}
	return h.div.class('flex w-max shrink-0 items-center gap-1.5').children(
		toggle('server'),
		toggle('player'),
		sides.warning === null
			? h.span.class('size-5 shrink-0').attr('aria-hidden', 'true')
			: HoverTip(h, {
					key: `warning:${key}`,
					text: t(sides.warning),
					trigger: h.span
						.class('inline-flex size-5 shrink-0 cursor-help items-center justify-center')
						.children(TriangleAlertIcon(h).attr('aria-hidden', 'true').class('size-5 text-orange')),
				}),
	)
}

/** Asks before a file is turned on where it may break, or off where it is needed. */
export const ConfirmSide = <M>(
	h: Html.H<M>,
	{
		intl,
		open,
		question: { side, enabled, warning, title },
		disabled,
		onConfirm,
		onClose,
	}: {
		readonly intl: VIntl
		readonly open: boolean
		/** Kept while the window closes. */
		readonly question: SideQuestion
		readonly disabled: boolean
		readonly onConfirm: M
		readonly onClose: M
	},
) => {
	const t = intl.formatMessage
	const which =
		`${enabled ? 'enable' : 'disable'}${side === 'server' ? 'Server' : 'Player'}` as const
	return NewModal(h, {
		key: 'confirm-side',
		props: {
			open,
			header: t(messages[which]),
			fade: 'warning',
			maxWidth: '500px',
			hasActions: true,
		},
		onEmit: { Hide: () => onClose, AfterHide: () => undefined },
		slots: {
			body: Admonition(h, {
				type: 'warning',
				header: t(messages[warning]),
				body: t(warning === 'performance' ? messages.performanceBody : messages[`${which}Body`], {
					project: title,
				}),
			}).class('shadow-none'),
			actions: h.div.class('flex justify-end gap-2').children(
				Button(h)
					.on('click', onClose)
					.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
				Button(h, { type: 'colored', color: 'orange', disabled })
					.on('click', onConfirm)
					.children(
						CheckIcon(h).attr('aria-hidden', 'true'),
						t(enabled ? commonMessages.enableButton : commonMessages.disableButton),
					),
			),
		},
	})
}
