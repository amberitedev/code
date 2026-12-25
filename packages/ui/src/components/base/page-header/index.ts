import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { PageHeaderProps } from './types.ts'

export type { PageHeaderProps } from './types.ts'

/**
 * Top header layout for project, user, instance and server pages.
 * `titleSlot` and `summarySlot` override the `title` and `summary` strings when custom markup is
 * needed.
 */
export const PageHeader = <M, R = never, ActionsR = never>(
	h: Html.H<M>,
	{
		title,
		summary = null,
		headerClass = '',
		rowClass = '',
		mainClass = '',
		titleClass = '',
		truncateTitle = false,
		divider = true,
		bottomPadding = true,
		disableLineClamp = false,
		leading,
		titleSlot,
		badges,
		summarySlot,
		metadata,
		actions,
	}: PageHeaderProps & {
		readonly leading?: View.Children<M, R> | undefined
		readonly titleSlot?: View.Children<M, R> | undefined
		readonly badges?: View.Children<M, R> | undefined
		readonly summarySlot?: View.Children<M, R> | undefined
		readonly metadata?: View.Children<M, R> | undefined
		readonly actions?: View.Children<M, ActionsR> | undefined
	},
) => {
	const hasSummary = Boolean(summary) || summarySlot !== undefined
	return h.div
		.class(
			'flex flex-col gap-2',
			divider && 'border-0 border-b border-solid border-divider',
			bottomPadding && 'pb-4',
			headerClass,
		)
		.children(
			// The metadata is drawn once, since a second copy would mount its tooltips twice. Below `md`
			// the row is a grid that sees through `main` and its column, so the metadata can be last.
			h.div
				.class(
					'flex flex-wrap items-start gap-4 max-md:grid max-md:grid-cols-[auto_minmax(0,1fr)] max-md:justify-items-start max-md:[&>:not(:first-child)]:col-span-full',
					rowClass,
				)
				.children(
					h.div
						.class('flex min-w-0 flex-1 gap-4 max-md:contents', mainClass)
						.children(
							leading !== undefined &&
								h.div
									.class('flex shrink-0 items-center gap-4 max-md:self-center')
									.children(leading),
							h.div
								.class('flex min-w-0 flex-1 flex-col justify-center gap-2 max-md:contents')
								.children(
									h.div
										.class(
											'flex flex-col justify-center gap-1.5 max-md:min-w-0 max-md:self-center',
											leading === undefined && 'max-md:col-span-full',
										)
										.children(
											h.div
												.class('flex flex-wrap items-center gap-2')
												.children(
													h.h1
														.class(
															'm-0 min-w-0 max-w-full text-2xl font-semibold leading-none text-contrast',
															truncateTitle && 'truncate',
															titleClass,
														)
														.children(titleSlot !== undefined ? titleSlot : title),
													badges,
												),
											hasSummary &&
												h.p
													.class('m-0 max-w-[44rem]', !disableLineClamp && 'line-clamp-2')
													.children(summarySlot !== undefined ? summarySlot : summary),
										),
									metadata !== undefined &&
										h.div
											.class(
												'max-md:order-1 max-md:col-span-full max-md:-mt-2 max-md:flex max-md:justify-between max-md:justify-self-stretch',
											)
											.children(metadata),
								),
						),
					actions,
				),
		)
}
