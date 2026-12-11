import './ProgressSpinner.css'

import type { Html } from 'effect/ui/html'

const scoped = 'data-v-84996c4b'

/** A ring that fills clockwise with `progress` out of `max`. */
export const ProgressSpinner = <M>(
	h: Html.H<M>,
	{ progress, max = 1 }: { readonly progress: number; readonly max?: number },
) => {
	const ring = (opacity: string) =>
		h.svg
			.attr(scoped, '')
			.attrs({
				width: '24',
				height: '24',
				xmlns: 'http://www.w3.org/2000/svg',
				fill: 'none',
				viewBox: '0 0 24 24',
			})
			.children(
				h.circle.attr(scoped, '').attrs({
					opacity,
					cx: '12',
					cy: '12',
					r: '10',
					stroke: 'currentColor',
					'stroke-width': '4',
				}),
			)
	return h.span
		.attr(scoped, '')
		.class('relative flex items-center justify-center')
		.children(
			ring('0.25').class('absolute'),
			ring('0.75')
				.class('absolute progress-circle')
				.style({ '--_progress': `${(progress / max) * 100}%` }),
		)
}
