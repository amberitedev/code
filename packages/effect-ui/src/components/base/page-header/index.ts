import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

import type { PageHeaderProps } from './types.ts'

export type { PageHeaderProps } from './types.ts'

/**
 * Top header layout for project, user, instance and server pages.
 * `summarySlot` overrides the `summary` string when custom markup is needed.
 */
export const PageHeader = <M, R = never>(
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
		badges,
		summarySlot,
		metadata,
		actions,
	}: PageHeaderProps & {
		readonly leading?: View.Children<M, R>
		readonly badges?: View.Children<M, R>
		readonly summarySlot?: View.Children<M, R>
		readonly metadata?: View.Children<M, R>
		readonly actions?: View.Children<M, R>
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
			h.div
				.class('flex flex-wrap items-start gap-4 max-md:flex-col', rowClass)
				.children(
					h.div
						.class('flex min-w-0 flex-1 gap-4', mainClass)
						.children(
							leading !== undefined &&
								h.div.class('flex shrink-0 items-center gap-4').children(leading),
							h.div
								.class('flex min-w-0 flex-1 flex-col justify-center gap-2')
								.children(
									h.div
										.class('flex flex-col justify-center gap-1.5')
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
														.children(title),
													badges,
												),
											hasSummary &&
												h.p
													.class('m-0 max-w-[44rem]', !disableLineClamp && 'line-clamp-2')
													.children(summarySlot !== undefined ? summarySlot : summary),
										),
									metadata !== undefined && h.div.class('max-md:hidden').children(metadata),
								),
						),
					actions,
				),
			metadata !== undefined && h.div.class('flex justify-between md:hidden').children(metadata),
		)
}
