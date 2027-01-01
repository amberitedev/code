import './TasksButton.css'

import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { useFormatNumber } from '@amberite/ui/composables/format-number'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { Transition } from '@amberite/ui/transition'
import ArrowDownIcon from '@modrinth/assets/icons/arrow-down.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import { Mount } from 'effect/ui'
import { type Html, HtmlMount } from 'effect/ui/html'

const messages = defineMessages({
	tasks: { id: 'app.download-manager.tasks', defaultMessage: 'Tasks' },
	show: { id: 'app.download-manager.show-tasks', defaultMessage: 'Show tasks' },
	hide: { id: 'app.download-manager.hide-tasks', defaultMessage: 'Hide tasks' },
	attention: { id: 'app.download-manager.attention', defaultMessage: 'Needs attention' },
	count: {
		id: 'app.download-manager.task-count',
		defaultMessage: '{count, plural, one {# task} other {# tasks}}',
	},
	failed: { id: 'app.download-manager.failed', defaultMessage: 'Failed' },
})

/**
 * The title bar's Tasks button: a ring filled as far as the running tasks are. It opens into a pill
 * that names the task while it is hovered, while the panel is open, and when one starts, finishes or
 * fails.
 */
export const TasksButton = <M>(
	h: Html.H<M>,
	intl: VIntl,
	{
		trigger,
		open,
		hovered,
		shown,
		announced,
		finished,
		activeCount,
		progress,
		held,
		attention,
		rate,
		summaryWidth,
		onHover,
		onMeasure,
	}: {
		/** Makes a `<button>` the one that opens the panel. */
		readonly trigger: (
			button: ReturnType<typeof h.button.class>,
		) => ReturnType<typeof h.button.class>
		readonly open: boolean
		readonly hovered: boolean
		/** The announced task, else the first that runs or failed. */
		readonly shown: { readonly title: string; readonly failed: boolean } | undefined
		readonly announced: boolean
		/** The announced task just finished. */
		readonly finished: boolean
		readonly activeCount: number
		/** How far the running tasks are together, from 0 to 1. */
		readonly progress: number
		/** No task is moving: each one waits for its turn or is being cancelled. */
		readonly held: boolean
		/** Something failed. */
		readonly attention: boolean
		readonly rate: string
		readonly summaryWidth: number
		readonly onHover: (hovered: boolean) => M
		readonly onMeasure: (width: number) => M
	},
) => {
	const t = intl.formatMessage
	const peeking = shown !== undefined && (hovered || open || announced)
	const percent = Math.round(Math.max(0, Math.min(1, progress)) * 100)
	const title =
		!announced && activeCount > 1 ? t(messages.count, { count: activeCount }) : (shown?.title ?? '')
	const aux =
		shown?.failed === true ? t(messages.failed) : finished || held || activeCount === 0 ? '' : rate

	const ring = () =>
		h.span
			.key('ring')
			.class(
				'col-start-1 row-start-1 grid size-6 place-items-center',
				held ? 'text-secondary' : 'text-contrast',
			)
			.attr('aria-hidden', 'true')
			.children(
				h.svg
					.class('col-start-1 row-start-1 size-6 -rotate-90')
					.attrs({
						viewBox: '0 0 24 24',
						fill: 'none',
						stroke: 'currentColor',
						'stroke-width': '2.4',
						'stroke-linecap': 'round',
					})
					.children(
						h.circle.attrs({ cx: '12', cy: '12', r: '9.5', 'stroke-opacity': '0.18' }),
						h.circle.class('tasks-button-arc').attrs({
							cx: '12',
							cy: '12',
							r: '9.5',
							pathLength: '100',
							'stroke-dasharray': `${percent} 100`,
							// A round cap would draw a dot at zero.
							'stroke-opacity': percent === 0 ? '0' : '1',
						}),
					),
				activeCount > 1
					? h.span
							.class('col-start-1 row-start-1 text-xs font-bold leading-none tabular-nums')
							.children(useFormatNumber(intl)(activeCount))
					: ArrowDownIcon(h).class('col-start-1 row-start-1 size-3').attr('stroke-width', '3'),
			)
	const icon =
		activeCount > 0 && !peeking
			? ring()
			: finished
				? CheckIcon(h)
						.key('finished')
						.class('col-start-1 row-start-1 size-4 text-contrast')
						.attr('aria-hidden', 'true')
				: DownloadIcon(h)
						.key('idle')
						.class('col-start-1 row-start-1 size-4')
						.attr('aria-hidden', 'true')

	return h.div
		.key('button')
		.class('tasks-button relative flex h-9 shrink-0 text-sm font-medium leading-5')
		.style({
			width: peeking
				? `min(2.25rem + ${Math.ceil(summaryWidth)}px, max(2.25rem, 40vw))`
				: '2.25rem',
		})
		.on('pointerenter', onHover(true))
		.on('pointerleave', onHover(false))
		.children(
			Tooltip(h, {
				key: 'tip',
				text: shown === undefined && !open ? t(messages.tasks) : null,
				side: 'bottom',
				trigger: trigger(
					h.button.class(
						'relative isolate flex size-full min-w-0 cursor-pointer items-center justify-end overflow-hidden rounded-full border-0 p-0 text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-shadow',
						open
							? 'bg-surface-5'
							: peeking
								? 'bg-surface-4 active:bg-surface-5'
								: 'bg-transparent hover:bg-surface-4 active:bg-surface-5',
					),
				)
					.attr(
						'aria-label',
						[t(open ? messages.hide : messages.show), attention && t(messages.attention)]
							.filter(Boolean)
							.join(', '),
					)
					.children(
						h.span
							.class('tasks-button-fill pointer-events-none absolute inset-0 -z-10 bg-contrast')
							.style({
								transform: `scaleX(${finished ? 1 : percent / 100})`,
								opacity: peeking ? (held ? '0.06' : '0.12') : '0',
							})
							.attr('aria-hidden', 'true'),
						h.span
							.class(
								'absolute inset-y-0 right-9 flex w-max whitespace-nowrap transition-opacity duration-150 motion-reduce:transition-none',
								peeking ? 'opacity-100' : 'opacity-0',
							)
							.attr('aria-hidden', peeking ? undefined : 'true')
							.onMount(HtmlMount.Size().pipe(Mount.map(({ width }) => onMeasure(width))))
							.children(
								h.span.class('flex items-center gap-2 pl-3').children(
									Transition(h, {
										key: 'title',
										props: { name: 'tasks-button-title' },
										view: (transition) =>
											h.span
												.class('relative flex min-w-0 max-w-48')
												.children(
													transition.el(
														h.span.key(title).class('block truncate text-contrast').children(title),
													),
												),
									}),
									aux !== '' && h.span.class('shrink-0 tabular-nums').children(aux),
								),
							),
						Transition(h, {
							key: 'icon',
							props: { name: 'tasks-button-icon' },
							view: (transition) =>
								h.span
									.class('relative grid size-9 shrink-0 place-items-center')
									.children(
										transition.el(icon),
										(finished || attention) &&
											h.span
												.class(
													'absolute right-1.5 top-1.5 size-1.5 rounded-full ring-2',
													finished ? 'bg-green' : 'bg-red',
													open
														? 'ring-surface-5'
														: peeking || hovered
															? 'ring-surface-4'
															: 'ring-bg-chrome',
												)
												.attr('aria-hidden', 'true'),
									),
						}),
					),
			}),
		)
}
