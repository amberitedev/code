import './Slider.css'

import type { Html } from 'effect/ui/html'

import { Input } from './inputs/Input.ts'

/**
 * Modrinth's Slider: a range with its ends labelled and a number field beside it. `onInput`
 * follows the drag; `onChange` sends the value once it rests, from the range or the field.
 */
export const Slider = <M>(
	h: Html.H<M>,
	{
		value,
		min,
		max,
		step = 1,
		unit,
		label,
		disabled = false,
		onInput,
		onChange,
	}: {
		readonly value: number
		readonly min: number
		readonly max: number
		readonly step?: number
		/** Written after the top label, such as `GiB`. */
		readonly unit?: string | undefined
		/** The accessible name of the range and the field. */
		readonly label: string
		readonly disabled?: boolean
		readonly onInput: (value: number) => M
		readonly onChange: (value: number) => M
	},
) => {
	const fit = (raw: number) =>
		Number.isFinite(raw)
			? Math.max(min, Math.min(max, min + Math.round((raw - min) / step) * step))
			: min
	const percent = max > min ? ((value - min) / (max - min)) * 100 : 0
	const chars = Math.max(String(min).length, String(max).length, 2)
	const end = (text: string) =>
		h.span.class('shrink-0 whitespace-nowrap py-2 leading-5 text-secondary').children(text)
	return h.div.class('flex w-full items-center gap-4').children(
		end(String(min)),
		h.div
			.class(
				'relative mx-2 h-10 min-w-0 flex-1',
				disabled
					? 'opacity-50 [--slider-fill:var(--color-text-tertiary)]'
					: '[--slider-fill:var(--color-brand)]',
			)
			.children(
				h.input
					.attrs({
						type: 'range',
						min: String(min),
						max: String(max),
						step: String(step),
						'aria-label': label,
						disabled: disabled ? '' : undefined,
					})
					.prop('value', String(value))
					.class(
						'slider absolute top-0 h-full min-h-0 appearance-none overflow-visible border-0 bg-transparent p-0 shadow-none outline-none',
						disabled
							? 'cursor-not-allowed'
							: value === min
								? 'cursor-e-resize'
								: value === max
									? 'cursor-w-resize'
									: 'cursor-ew-resize',
					)
					.on('input', ({ value: raw }) => onInput(fit(Number(raw))))
					.on('change', ({ value: raw }) => onChange(fit(Number(raw)))),
				h.div
					.class(
						'slider-track pointer-events-none absolute inset-x-0 top-1/2 h-[6px] -translate-y-1/2 rounded-full bg-surface-5',
					)
					.children(
						h.div
							.class('filled-slider-track relative h-full rounded-full bg-[--slider-fill]')
							.style({ width: `${percent}%` })
							.children(
								h.div.class(
									'slider-thumb absolute top-[-13px] right-[-5px] h-8 w-[10px] rounded-full bg-[--slider-fill]',
								),
							),
					),
			),
		end(unit ? `${max} ${unit}` : String(max)),
		Input(h, {
			value,
			type: 'number',
			min,
			max,
			step,
			disabled,
			wrapperClass: 'slider-value shrink-0',
			inputClass: 'text-center',
			inputAttrs: { 'aria-label': label, style: `--value-chars: ${chars}` },
			input: (field) => field.on('change', ({ value: raw }) => onChange(fit(Number(raw)))),
		}),
	)
}
