import './LoadingBar.css'

import type { Html } from 'effect/ui/html'

export interface LoadingBarProps {
	/** Whether a load is running: the old bar read it from the loading state provider. */
	readonly active: boolean
	/** Bar height in pixels. */
	readonly height?: number
	/** Background gradient. Defaults to the brand color. */
	readonly color?: string
	/** Total bar fill duration in ms (visual progress easing). */
	readonly duration?: number
	/** Delay in ms before the bar becomes visible after a load begins. */
	readonly throttle?: number
	/** CSS position. Use `absolute` when wrapping in a custom positioned container. */
	readonly position?: 'fixed' | 'absolute'
	readonly offsetTop?: string
	readonly offsetLeft?: string
	readonly offsetRight?: string
}

/**
 * The page load bar. The fill and the show delay run as a CSS animation on transform and opacity,
 * so the bar costs no main-thread work while a page loads. A load that ends inside `throttle`
 * never shows it.
 */
export const LoadingBar = <M>(
	h: Html.H<M>,
	{
		active,
		height = 2,
		color = 'var(--loading-bar-gradient)',
		duration = 1000,
		throttle = 0,
		position = 'fixed',
		offsetTop = '0',
		offsetLeft = '0',
		offsetRight = '0',
	}: LoadingBarProps,
) =>
	h.div
		.attr('data-v-a0278a6a', '')
		.class('modrinth-loading-bar', active && 'active')
		.style({
			position,
			top: offsetTop,
			right: offsetRight,
			left: offsetLeft,
			height: `${height}px`,
			borderRadius: `${height}px`,
			background: color,
			'--loading-bar-duration': `${duration}ms`,
			'--loading-bar-delay': `${throttle}ms`,
		})
