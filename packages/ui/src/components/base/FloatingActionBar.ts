import './FloatingActionBar.css'

import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import { Mount, type View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntlFormatters } from '../../composables/i18n.ts'
import type { Icon } from '../../icons/Icon.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { Button } from './buttons/Button.ts'
import type { ButtonProps } from './buttons/types.ts'

const messages = defineMessages({
	selectedCount: {
		id: 'content.selection-bar.selected-count-simple',
		defaultMessage: '{count, number} selected',
	},
})

/** The width the bar has room for, from its `max-width` and what its parent leaves. */
const roomFor = (bar: HTMLElement, parent: HTMLElement) => {
	const { paddingLeft, paddingRight } = getComputedStyle(parent)
	const room = parent.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight)
	const { maxWidth } = getComputedStyle(bar)
	return maxWidth.endsWith('%') ? (room * Number.parseFloat(maxWidth)) / 100 : room
}

/** Slides a copy of the bar out, since the bar itself is gone with the selection. */
const slideOut = (bar: Element) => {
	const copy = bar.cloneNode(true) as HTMLElement
	copy.classList.add('floating-action-bar-leaving')
	copy.inert = true
	copy.ariaHidden = 'true'
	document.body.append(copy)
	const sliding = copy.getAnimations().map((animation) => animation.finished)
	void Promise.allSettled(sliding).then(() => copy.remove())
}

/**
 * Marks the bar `data-compact` while its buttons don't fit with their labels, and slides it out
 * when it leaves.
 */
export const FitActionBar = Mount.make('FitActionBar', {}, (bar: HTMLElement) =>
	Effect.acquireUseRelease(
		Effect.sync(() => {
			const parent = bar.parentElement ?? bar
			const fit = () => {
				const labelled = bar.cloneNode(true) as HTMLElement
				labelled.removeAttribute('data-compact')
				Object.assign(labelled.style, {
					position: 'absolute',
					visibility: 'hidden',
					width: 'max-content',
					minWidth: '0',
					maxWidth: 'none',
				})
				parent.append(labelled)
				// Unlike its rectangle, this leaves out how far the bar has scaled in.
				const width = labelled.offsetWidth
				labelled.remove()
				bar.toggleAttribute('data-compact', width > roomFor(bar, parent))
			}
			const resizes = new ResizeObserver(fit)
			resizes.observe(parent)
			resizes.observe(bar)
			fit()
			return () => {
				resizes.disconnect()
				slideOut(parent)
			}
		}),
		() => Effect.never,
		(leave) => Effect.sync(leave),
	),
)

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
		prefix,
		onClear,
		clearDisabled = false,
		hideWhenModalOpen = true,
		actions,
	}: {
		readonly intl: VIntlFormatters
		/** Names the bar for a screen reader. */
		readonly label: string
		readonly count: number
		/** In place of "3 selected", such as while a change runs on them. */
		readonly countLabel?: string | undefined
		/** Before the count, such as the icons of what is selected. */
		readonly prefix?: View.Content<M> | undefined
		readonly onClear: M
		readonly clearDisabled?: boolean
		/** Slides out while a popup is open; without it, the bar stays behind the popup. */
		readonly hideWhenModalOpen?: boolean
		readonly actions: View.Children<M, R>
	},
) => {
	const clearLabel = intl.formatMessage(commonMessages.clearButton)
	return h.div
		.attrs({ 'aria-live': 'polite', 'data-hides-for-modals': hideWhenModalOpen ? '' : undefined })
		.class(
			'floating-action-bar pointer-events-none fixed bottom-0 left-[var(--left-bar-width,0px)] right-[var(--right-bar-width,0px)] z-20 p-4 drop-shadow-2xl',
		)
		.children(
			h.div
				.attrs({ role: 'toolbar', 'aria-label': label })
				.class(
					'pointer-events-auto relative mx-auto flex w-fit min-w-[min(560px,100%)] max-w-full items-center gap-1.5 overflow-clip rounded-[20px] border border-solid border-surface-5 bg-surface-3 px-3 py-2.5 shadow-[0px_1px_3px_0px_rgba(0,0,0,0.3),0px_6px_10px_0px_rgba(0,0,0,0.15)] md:max-w-[75%]',
				)
				.onMount(FitActionBar({}))
				.children(
					h.div.class('flex min-w-0 items-center gap-0.5').children(
						prefix,
						h.span
							.class('px-4 py-2.5 text-base font-semibold tabular-nums text-contrast')
							.children(countLabel),
						FloatingActionBarDivider(h),
						h.span.class('floating-action-bar-clear contents').children(
							Tooltip(h, {
								key: 'clear-selection',
								text: clearLabel,
								trigger: Button(h, { type: 'quiet', disabled: clearDisabled })
									.attr('aria-label', clearLabel)
									.on('click', onClear)
									.children(
										XIcon(h).class('floating-action-bar-icon').attr('aria-hidden', 'true'),
										h.span.class('floating-action-bar-label').children(clearLabel),
									),
							}),
						),
					),
					h.div.class('ml-auto flex items-center gap-0.5').children(actions),
				),
		)
}
