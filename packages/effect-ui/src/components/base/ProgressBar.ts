import './ProgressBar.css'

import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

const scoped = 'data-v-797073aa'

const colors = {
	brand: { fg: 'bg-brand', bg: 'bg-brand-highlight' },
	green: { fg: 'bg-green', bg: 'bg-bg-green' },
	red: { fg: 'bg-red', bg: 'bg-bg-red' },
	orange: { fg: 'bg-orange', bg: 'bg-bg-orange' },
	blue: { fg: 'bg-blue', bg: 'bg-bg-blue' },
	purple: { fg: 'bg-purple', bg: 'bg-bg-purple' },
	gray: { fg: 'bg-gray', bg: 'bg-bg-gray' },
}

export type ProgressBarColor = keyof typeof colors

/**
 * A bar filled to `progress` out of `max`, or sweeping while `waiting`. `progressIcon` replaces the
 * spinner beside the percentage, as the old `#progress-icon` slot did.
 */
export const ProgressBar = <M, R = never>(
	h: Html.H<M>,
	{
		progress,
		max = 1,
		color = 'brand',
		waiting = false,
		fullWidth = false,
		striped = false,
		gradientBorder = true,
		animated = true,
		label,
		labelClass,
		showProgress = false,
		progressIcon,
	}: {
		readonly progress: number
		readonly max?: number
		readonly color?: ProgressBarColor
		readonly waiting?: boolean
		readonly fullWidth?: boolean
		readonly striped?: boolean
		readonly gradientBorder?: boolean
		readonly animated?: boolean
		readonly label?: string | undefined
		readonly labelClass?: string | undefined
		readonly showProgress?: boolean
		readonly progressIcon?: View.Content<M, R>
	},
) => {
	const percent = progress / max
	return h.div
		.attr(scoped, '')
		.class('flex w-full flex-col gap-2', !fullWidth && 'max-w-[15rem]')
		.children(
			(label || showProgress) &&
				h.div
					.attr(scoped, '')
					.class('flex items-center justify-between')
					.children(
						label && h.span.attr(scoped, '').class(labelClass).children(label),
						showProgress &&
							h.div
								.attr(scoped, '')
								.class('flex items-center gap-1 text-sm text-secondary')
								.children(
									h.span.attr(scoped, '').children(`${Math.round(percent * 100)}%`),
									progressIcon ??
										SpinnerIcon(h)
											.attr(scoped, '')
											.class('size-5 animate-spin')
											.attr('aria-hidden', 'true'),
								),
					),
			h.div
				.attr(scoped, '')
				.attrs({
					role: 'progressbar',
					'aria-valuenow': waiting ? undefined : String(Math.round(percent * 100)),
					'aria-valuemin': '0',
					'aria-valuemax': '100',
					'aria-label': label || undefined,
				})
				.class('flex h-2 w-full overflow-hidden rounded-full', colors[color].bg)
				.children(
					h.div
						.attr(scoped, '')
						.class(
							'rounded-full progress-bar',
							colors[color].fg,
							animated && 'progress-bar--animated',
							waiting && 'progress-bar--waiting',
							gradientBorder && 'progress-bar--gradient-border',
							striped && `progress-bar--striped--${color}`,
						)
						.style({ width: waiting ? undefined : `${percent * 100}%` }),
				),
		)
}
