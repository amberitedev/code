import type { Html } from 'effect/ui/html'

import { Tooltip } from '../floating/Tooltip.ts'

// A bar split into colored parts by size, like the content storage bar in Resources. Each part
// names itself on hover; `legend` also lists them under the bar with their values. Without `max`
// the parts fill the bar; with it, what they leave of `max` stays empty.
export type BarSegment = {
	readonly id: string
	/** Shown on hover and in the legend. */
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
	return h.div.class('flex flex-col gap-3').children(
		h.div
			.class('flex h-3.5 gap-0.5 overflow-hidden rounded-full bg-surface-5')
			.attr('aria-hidden', 'true')
			.children(
				segments.map(
					(segment) =>
						segment.value > 0 &&
						Tooltip(h, {
							key: segment.id,
							text: segment.display ? `${segment.label} · ${segment.display}` : segment.label,
							// The legend says the same to a screen reader, so the bar is out of the Tab order.
							trigger: h.button
								.attrs({ type: 'button', tabindex: '-1' })
								.class(
									'h-full min-w-0 cursor-default bg-linear-to-b from-white/10 to-black/10 motion-safe:transition-[flex-grow] motion-safe:duration-300',
									segment.color,
								)
								.style({ flexGrow: String(segment.value), flexBasis: '0%' }),
						}),
				),
				rest > 0 &&
					h.div
						.key('rest')
						.class('min-w-0')
						.style({ flexGrow: String(rest), flexBasis: '0%' }),
			),
		legend &&
			h.dl.class('m-0 flex flex-wrap gap-x-6 gap-y-2').children(
				segments.map((segment) =>
					h.div
						.key(segment.id)
						.class('flex items-center gap-2 whitespace-nowrap')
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
								.class('m-0 font-semibold tabular-nums text-contrast')
								.children(String(segment.display ?? segment.value)),
						),
				),
			),
	)
}
