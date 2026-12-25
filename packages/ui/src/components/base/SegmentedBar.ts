import type { Html } from 'effect/ui/html'

import { Tooltip } from '../floating/Tooltip.ts'

// A bar split into colored parts by size, like the content storage bar in Resources. `legend` lists
// the parts under the bar with their values; without it, each names itself on hover. Without `max`
// the parts fill the bar; with it, what they leave of `max` stays empty.
export type BarSegment = {
	readonly id: string
	/** Shown in the legend, or on hover without one. */
	readonly label: string
	readonly value: number
	/** A background class, such as `bg-blue`. */
	readonly color: string
	/** The value as the legend shows it, such as `1.2 GiB`. */
	readonly display?: string | undefined
}

export const SegmentedBar = <M>(
	h: Html.H<M>,
	{
		segments,
		legend = false,
		max,
	}: {
		readonly segments: ReadonlyArray<BarSegment>
		readonly legend?: boolean
		readonly max?: number | undefined
	},
) => {
	const rest =
		max === undefined
			? 0
			: max - segments.reduce((sum, segment) => sum + Math.max(segment.value, 0), 0)
	const part =
		'h-full min-w-0 bg-linear-to-b from-white/10 to-black/10 motion-safe:transition-[flex-grow] motion-safe:duration-300'
	const share = (value: number) => ({ flexGrow: String(value), flexBasis: '0%' })
	return h.div.class('flex flex-col gap-3', legend && '@container').children(
		h.div
			.class('flex h-3.5 gap-0.5 overflow-hidden rounded-full bg-surface-5')
			.attr('aria-hidden', 'true')
			.children(
				segments.map(
					(segment) =>
						segment.value > 0 &&
						(legend
							? h.div.key(segment.id).class(part, segment.color).style(share(segment.value))
							: Tooltip(h, {
									key: segment.id,
									text: segment.display ? `${segment.label} · ${segment.display}` : segment.label,
									trigger: h.button
										.attrs({ type: 'button', tabindex: '-1' })
										.class(part, 'cursor-default', segment.color)
										.style(share(segment.value)),
								})),
				),
				rest > 0 && h.div.key('rest').class('min-w-0').style(share(rest)),
			),
		legend &&
			h.dl.class('m-0 grid grid-cols-1 gap-3 @lg:grid-cols-3 @lg:gap-4').children(
				segments.map((segment) =>
					h.div
						.key(segment.id)
						.class('flex flex-wrap items-center gap-2')
						.children(
							h.dt
								.class('flex items-center gap-2')
								.children(
									h.span
										.class('size-3 shrink-0 rounded-full', segment.color)
										.attr('aria-hidden', 'true'),
									` ${segment.label}`,
								),
							h.dd
								.class('m-0 ml-auto font-semibold tabular-nums text-contrast @lg:ml-0')
								.children(String(segment.display ?? segment.value)),
						),
				),
			),
	)
}
