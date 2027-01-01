import './Slider.css'

import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { Input } from './inputs/Input.ts'

const FieldMessage = UiSchema.TaggedEnum({
	Typed: { text: Schema.String },
	Committed: { text: Schema.String },
	Left: {},
})

/** The number typed, once the user is done with it. */
const SliderFieldEvents = UiSchema.TaggedEnum({ Entered: { value: Schema.Number } })

/** A slider's number field. It keeps what is typed until the user leaves it or presses Enter. */
export const SliderField = Html.component({
	name: 'SliderField',
	props: Schema.Struct({
		value: Schema.Number,
		min: Schema.Number,
		max: Schema.Number,
		step: Schema.Number,
		label: Schema.String,
		disabled: Schema.Boolean,
	}),
	model: Schema.Struct({ typed: Schema.NullOr(Schema.String) }),
	message: FieldMessage,
	events: SliderFieldEvents,
}).make({
	init: () => ({ typed: null }),
	update: {
		Typed: ($, { text }) => $.evolve({ typed: () => text }),
		Committed: ($, { text }) => {
			const done = $.evolve({ typed: () => null })
			return text === '' ? done : done.emit(SliderFieldEvents.Entered({ value: Number(text) }))
		},
		// Typing the value it already had sends no change event.
		Left: ($) => $.evolve({ typed: () => null }),
	},
	view: (h, model) => {
		const { value, min, max, step, label, disabled } = h.props
		const decimals = (String(step).split('.')[1] ?? '').length
		const chars = Math.max(min.toFixed(decimals).length, max.toFixed(decimals).length, 2)
		return Input(h, {
			value: model.typed ?? value,
			type: 'number',
			size: 'medium',
			min,
			max,
			step,
			disabled,
			wrapperClass: 'slider-value shrink-0',
			inputClass: 'text-center',
			inputAttrs: { 'aria-label': label, style: `--value-chars: ${chars}` },
			onInput: (typed) => FieldMessage.Typed({ text: String(typed ?? '') }),
			input: (field) =>
				field
					.on('change', ({ value: text }) => FieldMessage.Committed({ text }))
					.on('blur', FieldMessage.Left()),
		})
	},
})

/**
 * Modrinth's Slider: a range with its ends labelled and, unless `field` is off, a number field
 * beside it. `onInput` follows the drag; `onChange` sends the value once it rests, from the range or the field. With
 * `stops` the range moves between round values, while the field takes any `step`.
 */
export const Slider = <M>(
	h: Html.H<M>,
	{
		value,
		min,
		max,
		step = 1,
		stops,
		unit,
		minLabel,
		maxLabel,
		snapPoints = [],
		snapRange = 100,
		label,
		disabled = false,
		field = true,
		onInput,
		onChange,
	}: {
		readonly value: number
		readonly min: number
		readonly max: number
		readonly step?: number
		/** The range stops at the multiples of this and at its two ends. */
		readonly stops?: number | undefined
		/** Written after the top label, such as `GiB`. */
		readonly unit?: string | undefined
		/** The ends' labels, in place of the numbers. */
		readonly minLabel?: string | undefined
		readonly maxLabel?: string | undefined
		/** Values marked on the track, which a drag within `snapRange` of one lands on. */
		readonly snapPoints?: ReadonlyArray<number>
		readonly snapRange?: number
		/** The accessible name of the range and the field. */
		readonly label: string
		readonly disabled?: boolean
		/** Whether the number field shows. Without it, the owner shows the value. */
		readonly field?: boolean
		readonly onInput: (value: number) => M
		readonly onChange: (value: number) => M
	},
) => {
	const fit = (raw: number) =>
		Number.isFinite(raw)
			? Math.max(
					min,
					Math.min(max, Number((min + Math.round((raw - min) / step) * step).toFixed(8))),
				)
			: min
	const within = (raw: number) => Math.max(min, Math.min(max, raw))
	const snap = (raw: number) => {
		const near = snapPoints
			.map((point) => ({ point, distance: Math.abs(point - raw) }))
			.filter(
				({ point, distance }) =>
					distance < snapRange &&
					// A step away from a snap point must leave it. Stops are far enough apart to do so.
					(stops !== undefined || distance < Math.abs(point - value)),
			)
			.toSorted((a, b) => a.distance - b.distance)[0]
		if (near !== undefined) return near.point
		if (stops !== undefined) {
			const below = Math.floor(raw / stops) * stops
			const [low, high] = [within(below), within(below + stops)]
			return raw - low <= high - raw ? low : high
		}
		return fit(raw)
	}
	// The range's own steps are finer than the stops, so that it can show a value between two.
	const stopFrom = (key: string) =>
		stops === undefined
			? value
			: key === 'ArrowRight' || key === 'ArrowUp'
				? within((Math.floor(value / stops) + 1) * stops)
				: key === 'ArrowLeft' || key === 'ArrowDown'
					? within((Math.ceil(value / stops) - 1) * stops)
					: value
	const at = (point: number) => (max > min ? ((point - min) / (max - min)) * 100 : 0)
	const percent = at(value)
	const marks = snapPoints.filter((point) => point > min && point < max)
	const markRow = (filled: boolean) =>
		marks.map((point) =>
			h.span
				.key(`${filled ? 'filled' : 'empty'}-${point}`)
				.class(
					'absolute top-0 h-[18px] w-1.5 -translate-x-1/2 rounded-full',
					filled ? 'bg-(--slider-fill)' : 'bg-surface-5',
				)
				.style({ left: `${at(point)}%` }),
		)
	const end = (text: string) =>
		h.span
			.class('shrink-0 whitespace-nowrap py-2 text-base leading-5 text-secondary')
			.children(text)
	return h.div.class('flex w-full items-center gap-4').children(
		end(minLabel ?? String(min)),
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
					.on('input', ({ value: raw }) => onInput(snap(Number(raw))))
					.on('change', ({ value: raw }) => onChange(snap(Number(raw))))
					.on(
						'keydown',
						({ key }) => {
							const next = stopFrom(key)
							return next === value ? undefined : onChange(next)
						},
						{ preventDefault: true },
					),
				marks.length > 0 &&
					h.div
						.class(
							'snap-points pointer-events-none absolute inset-x-0 top-1/2 h-[18px] -translate-y-1/2',
						)
						.children(
							markRow(false),
							h.div
								.class('snap-points-filled absolute inset-0')
								.style({ clipPath: `inset(0 ${100 - percent}% 0 0)` })
								.children(markRow(true)),
						),
				h.div
					.class(
						'slider-track pointer-events-none absolute inset-x-0 top-1/2 h-[6px] -translate-y-1/2 rounded-full bg-surface-5',
					)
					.children(
						h.div
							.class('filled-slider-track relative h-full rounded-full bg-(--slider-fill)')
							.style({ width: `${percent}%` })
							.children(
								h.div.class(
									'slider-thumb absolute top-[-13px] right-[-5px] h-8 w-[10px] rounded-full bg-(--slider-fill)',
								),
							),
					),
			),
		end(maxLabel ?? (unit ? `${max} ${unit}` : String(max))),
		field &&
			SliderField(h, {
				key: label,
				props: { value, min, max, step, label, disabled },
				onEmit: { Entered: ({ value: entered }) => onChange(fit(entered)) },
			}),
	)
}
