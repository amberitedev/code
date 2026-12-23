import './PopupNotificationPanel.css'

import CheckCircleIcon from '@modrinth/assets/icons/check-circle.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import { Component, Mount, type View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntl } from '../../composables/i18n.ts'
import { Button } from '../base/buttons/Button.ts'
import { IconButton } from '../base/buttons/IconButton.ts'

const messages = defineMessages({
	close: { id: 'notifications.close', defaultMessage: 'Close' },
})

const PANEL_ID = 'popup-notifications'

/** The App's popups under the title bar. Whoever has one draws a `PopupNotification` where it is. */
export const PopupNotificationPanel = <M>(h: Html.H<M>) =>
	h.div.attr('id', PANEL_ID).class('popup-notification-group')

/**
 * Moves its element into the panel while it is mounted. The renderer still owns the element, so
 * a removed popup slides out as a copy.
 */
export const IntoPopupPanel = Mount.make('IntoPopupPanel', {}, (element: HTMLElement) =>
	Effect.suspend(() => {
		const home = element.parentNode
		document.getElementById(PANEL_ID)?.append(element)
		return Effect.never.pipe(
			Effect.ensuring(
				Effect.sync(() => {
					if (element.parentNode === home) return
					const leaving = element.cloneNode(true)
					if (leaving instanceof HTMLElement) {
						leaving.inert = true
						leaving.classList.add('popup-notification-leaving')
						leaving.addEventListener('animationend', () => leaving.remove())
						element.before(leaving)
					}
					home?.appendChild(element)
				}),
			),
			Effect.as(Component.noop),
		)
	}),
)

/** One popup in the panel, around a `NotificationToast` or a `StandardPopup`. */
export const PopupNotification = <M>(h: Html.H<M>) =>
	h.div.class('popup-notification').attr('role', 'status').onMount(IntoPopupPanel())

export interface PopupButton<M> {
	readonly label: string
	readonly onClick: M
	readonly icon?: (h: Html.H<M>) => View.Content<M>
}

/** A popup with a title, a text and buttons, the first in the brand color. */
export const StandardPopup = <M>(
	h: Html.H<M>,
	{
		intl,
		type,
		title,
		text,
		buttons,
		onDismiss,
	}: {
		readonly intl: VIntl
		readonly type: 'success' | 'info'
		readonly title: string
		readonly text: string
		readonly buttons: ReadonlyArray<PopupButton<M>>
		readonly onDismiss: M
	},
) =>
	h.div
		.class(
			'flex w-full flex-col gap-3 overflow-hidden rounded-2xl border border-solid border-surface-5 bg-bg-raised p-4 shadow-xl',
		)
		.children(
			h.div.class('flex w-full flex-col gap-2').children(
				h.div.class('flex items-center justify-between gap-2.5').children(
					h.div
						.class('flex min-w-0 flex-1 items-center gap-2')
						.children(
							h.div
								.class('flex items-center', type === 'success' ? 'text-contrast' : 'text-blue')
								.children((type === 'success' ? CheckCircleIcon(h) : InfoIcon(h)).class('h-5 w-5')),
							h.div.class('m-0 grow font-semibold text-contrast').children(title),
						),
					IconButton(h, {
						label: intl.formatMessage(messages.close),
						type: 'quiet',
						size: 'sm',
					})
						.class('-m-1.5 -mx-2')
						.on('click', onDismiss)
						.children(XIcon(h)),
				),
				h.span.class('text-primary').children(text),
			),
			buttons.length > 0 &&
				h.div.class('flex gap-1.5').children(
					buttons.map(({ label, icon, onClick }, index) =>
						Button(h, index === 0 ? { type: 'colored', color: 'brand' } : {})
							.key(label)
							.on('click', onClick)
							.children(icon?.(h), label),
					),
				),
		)
