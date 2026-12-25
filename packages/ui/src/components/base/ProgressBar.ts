import './ProgressBar.css'

import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { Progress } from 'effect/ui/kit'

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
 * A bar filled to `progress` out of `max`, or full and dimmed while `waiting`, on the kit's
 * `Progress`. `progressIcon` replaces the spinner beside the percentage.
 */
export const ProgressBar = <M, R = never>(
	h: Html.H<M>,
	{
		key,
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
		readonly key?: string | undefined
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
) =>
	Progress(h, {
		...(key === undefined ? {} : { key }),
		props: { value: waiting ? null : progress, max },
		view: (bar) =>
			bar
				.root(h.div.class('flex w-full flex-col gap-2', !fullWidth && 'max-w-[15rem]'))
				.attr('aria-label', label ? undefined : 'Progress')
				.children(
					(label || showProgress) &&
						h.div
							.class('flex items-center justify-between')
							.children(
								label && bar.label(h.span.class(labelClass)).children(label),
								showProgress &&
									h.div
										.class('flex items-center gap-1 text-sm text-secondary')
										.children(
											bar.value(h.span).children(`${Math.round((progress / max) * 100)}%`),
											progressIcon ?? SpinnerIcon(h).class('size-5').attr('aria-hidden', 'true'),
										),
							),
					bar
						.track(h.div.class('flex h-2 w-full overflow-hidden rounded-full', colors[color].bg))
						.children(
							bar.indicator(
								h.div.class(
									'rounded-full progress-bar',
									colors[color].fg,
									animated && 'progress-bar--animated',
									waiting && 'progress-bar--waiting',
									gradientBorder && 'progress-bar--gradient-border',
									striped && `progress-bar--striped--${color}`,
								),
							),
						),
				),
	})
