import './FloatingActionBar.css'

import XIcon from '@modrinth/assets/icons/x.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntlFormatters } from '../../composables/i18n.ts'
import type { Icon } from '../../icons/Icon.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { Button } from './buttons/Button.ts'
import type { ButtonProps } from './buttons/types.ts'

const messages = defineMessages({
	selectedCount: {
		id: 'content.selection-bar.selected-count-simple',
		defaultMessage: '{count, number} selected',
	},
})

export const FloatingActionBarDivider = <M>(h: Html.H<M>) =>
	h.div.class('mx-1 h-6 w-px shrink-0 bg-surface-5').attr('aria-hidden', 'true')

/** A button of the bar, which drops its label while the bar is narrow. */
export const FloatingActionBarButton = <M>(
	h: Html.H<M>,
	{
		label,
		icon,
		...button
	}: Omit<ButtonProps, 'type'> & { readonly label: string; readonly icon: Icon },
) =>
	Button(h, { ...button, type: 'quiet' })
		.attr('aria-label', label)
		.children(
			icon(h).attr('aria-hidden', 'true'),
			h.span.class('floating-action-bar-label').children(label),
		)

/**
 * The bar of actions on what is selected, floating at the bottom of the page. The caller draws it
 * only while something is: `FloatingActionBar(h, { intl, label, count, onClear, actions: [...] })`.
 */
export const FloatingActionBar = <M, R = never>(
	h: Html.H<M>,
	{
		intl,
		label,
		count,
		countLabel = intl.formatMessage(messages.selectedCount, { count }),
		onClear,
		clearDisabled = false,
		long = false,
		actions,
	}: {
		readonly intl: VIntlFormatters
		/** Names the bar for a screen reader. */
		readonly label: string
		readonly count: number
		/** In place of "3 selected", such as while a change runs on them. */
		readonly countLabel?: string | undefined
		readonly onClear: M
		readonly clearDisabled?: boolean
		/** Has so many actions that only a wide page has room for their labels. */
		readonly long?: boolean
		readonly actions: View.Children<M, R>
	},
) =>
	h.div
		.attrs({ 'aria-live': 'polite', 'data-long': long ? '' : undefined })
		.class(
			'floating-action-bar pointer-events-none fixed bottom-0 left-[var(--left-bar-width,0px)] right-[var(--right-bar-width,0px)] z-20 p-4 drop-shadow-2xl @container',
		)
		.children(
			h.div
				.attrs({ role: 'toolbar', 'aria-label': label })
				.class(
					'pointer-events-auto relative mx-auto flex w-fit min-w-[min(560px,100%)] max-w-full items-center gap-1.5 overflow-clip rounded-[20px] border border-solid border-surface-5 bg-surface-3 px-3 py-2.5 shadow-[0px_1px_3px_0px_rgba(0,0,0,0.3),0px_6px_10px_0px_rgba(0,0,0,0.15)] md:max-w-[75%]',
				)
				.children(
					h.div.class('flex min-w-0 items-center gap-0.5').children(
						h.span
							.class('px-4 py-2.5 text-base font-semibold tabular-nums text-contrast')
							.children(countLabel),
						FloatingActionBarDivider(h),
						Button(h, { type: 'quiet', disabled: clearDisabled })
							.attr('aria-label', intl.formatMessage(commonMessages.clearButton))
							.on('click', onClear)
							.children(
								XIcon(h).class('floating-action-bar-icon').attr('aria-hidden', 'true'),
								h.span
									.class('floating-action-bar-label')
									.children(intl.formatMessage(commonMessages.clearButton)),
							),
					),
					h.div.class('ml-auto flex items-center gap-0.5').children(actions),
				),
		)
