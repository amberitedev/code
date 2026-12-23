import type { Html } from 'effect/ui/html'

const WIDTH = 300
const HEIGHT = 142
const LINE_WIDTH = 3
const CONTROL_POINT_RATIO = 0.35

/** The line through `data`, level at each point, and its highest point's height. */
const sparklinePath = (data: ReadonlyArray<number>, max: number) => {
	const drawn = HEIGHT - LINE_WIDTH
	const step = WIDTH / Math.max(data.length - 1, 1)
	const points = data.map((value, index) => ({
		x: index * step,
		y: LINE_WIDTH / 2 + drawn * (1 - value / max),
	}))
	const bend = step * CONTROL_POINT_RATIO
	const line = points
		.map(({ x, y }, index) => {
			const previous = points[index - 1]
			return previous === undefined
				? `M${x},${y}`
				: `C${previous.x + bend},${previous.y} ${x - bend},${y} ${x},${y}`
		})
		.join('')
	return { line, top: Math.min(...points.map(({ y }) => y)) }
}

/** A stat card's recent values as a line behind it, orange once `warning`. */
export const ServerStatsSparkline = <M>(
	h: Html.H<M>,
	{
		id,
		data,
		max,
		warning,
	}: {
		/** Names the fill, so two on one page do not share it. */
		readonly id: string
		readonly data: ReadonlyArray<number>
		readonly max: number
		readonly warning: boolean
	},
) => {
	const { line, top } = sparklinePath(data, max)
	const bottom = HEIGHT - LINE_WIDTH / 2
	return h.svg
		.attrs({
			viewBox: `0 0 ${WIDTH} ${HEIGHT}`,
			preserveAspectRatio: 'none',
			'aria-hidden': 'true',
		})
		.class(
			'absolute -left-5 bottom-0 h-[142px] w-[calc(100%+40px)] overflow-visible',
			warning ? 'text-orange' : 'text-brand',
		)
		.children(
			h.defs.children(
				h.linearGradient
					.attrs({
						id,
						gradientUnits: 'userSpaceOnUse',
						x1: '0',
						x2: '0',
						y1: String(top),
						y2: String(bottom),
					})
					.children(
						h.stop.attrs({ offset: '0', 'stop-color': 'currentColor', 'stop-opacity': '0.0625' }),
						h.stop.attrs({ offset: '1', 'stop-color': '#fff', 'stop-opacity': '0.0025' }),
					),
			),
			h.path.attrs({ d: `${line}L${WIDTH},${bottom}L0,${bottom}Z`, fill: `url(#${id})` }),
			h.path.attrs({
				d: line,
				fill: 'none',
				stroke: 'currentColor',
				'stroke-width': String(LINE_WIDTH),
				'vector-effect': 'non-scaling-stroke',
			}),
		)
}
