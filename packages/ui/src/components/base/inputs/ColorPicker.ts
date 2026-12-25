import './ColorPicker.css'

import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Popover } from 'effect/ui/kit'

import { defineMessages } from '../../../composables/i18n.ts'
import { I18n } from '../../../providers/i18n.ts'
import { Tooltip } from '../../floating/Tooltip.ts'
import { InputFrame } from './InputFrame.ts'

const messages = defineMessages({
	saturationAndBrightness: {
		id: 'color-picker.saturation-and-brightness',
		defaultMessage: '{label} saturation and brightness',
	},
	hue: { id: 'color-picker.hue', defaultMessage: '{label} hue' },
	hexValue: { id: 'color-picker.hex-value', defaultMessage: '{label} hex value' },
})

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const HEX = /^#[0-9a-f]{6}$/i

/** Hue 0-360, saturation and brightness 0-100, as Modrinth's `colord` reads them. */
const hexToHsv = (hex: string) => {
	if (!HEX.test(hex)) return undefined
	const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255) as [
		number,
		number,
		number,
	]
	const max = Math.max(r, g, b)
	const delta = max - Math.min(r, g, b)
	const hue =
		delta === 0
			? 0
			: max === r
				? ((g - b) / delta + 6) % 6
				: max === g
					? (b - r) / delta + 2
					: (r - g) / delta + 4
	return { hue: hue * 60, saturation: max === 0 ? 0 : (delta / max) * 100, brightness: max * 100 }
}

const hsvToHex = (hue: number, saturation: number, brightness: number) => {
	const s = saturation / 100
	const v = brightness / 100
	const channel = (n: number) => {
		const k = (n + hue / 60) % 6
		const value = v - v * s * Math.max(0, Math.min(k, 4 - k, 1))
		return Math.round(value * 255)
			.toString(16)
			.padStart(2, '0')
	}
	return `#${channel(5)}${channel(3)}${channel(1)}`
}

const hexText = (hex: string) => hex.replace('#', '').toUpperCase()

// Saturation and brightness under the pointer while it presses and drags in the field.
export const FieldDrag = Mount.makeStream(
	'ColorPickerFieldDrag',
	{ args: {} },
	(field: HTMLElement) =>
		Stream.callback<{ readonly saturation: number; readonly brightness: number }>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					const update = (event: PointerEvent) => {
						const rect = field.getBoundingClientRect()
						Queue.offerUnsafe(queue, {
							saturation: (clamp(event.clientX - rect.left, 0, rect.width) / rect.width) * 100,
							brightness:
								100 - (clamp(event.clientY - rect.top, 0, rect.height) / rect.height) * 100,
						})
					}
					const down = (event: PointerEvent) => {
						field.setPointerCapture(event.pointerId)
						update(event)
					}
					const move = (event: PointerEvent) => {
						if (event.buttons === 1) update(event)
					}
					field.addEventListener('pointerdown', down)
					field.addEventListener('pointermove', move)
					return () => {
						field.removeEventListener('pointerdown', down)
						field.removeEventListener('pointermove', move)
					}
				}),
				(remove) => Effect.sync(remove),
			),
		),
)

const Message = UiSchema.TaggedEnum({
	Opened: {},
	Closed: {},
	Moved: { saturation: Schema.Number, brightness: Schema.Number },
	PressedFieldKey: { key: Schema.String, shift: Schema.Boolean },
	SlidHue: { hue: Schema.Number },
	TypedHex: { text: Schema.String },
	CommittedHex: {},
})

export const ColorPickerEvents = UiSchema.TaggedEnum({
	/** The picker opened and an edit session begins. */
	Focus: {},
	/** The colour changed while picking, as `#rrggbb`. */
	Input: { value: Schema.String },
	/** The picker closed and the edit session is committed. */
	Change: { value: Schema.String },
})

/**
 * Modrinth's `ColorPicker`: a swatch that opens a popup with a saturation and brightness field, a
 * hue slider and a hex box. The owner keeps `value` and sets it from `Input`.
 */
export const ColorPicker = Html.component({
	name: 'ColorPicker',
	props: Schema.Struct({
		value: Schema.String,
		label: Schema.String,
		disabled: Schema.optional(Schema.Boolean),
		size: Schema.optional(Schema.Literals(['sm', 'md'])),
	}),
	model: Schema.Struct({
		open: Schema.Boolean,
		hue: Schema.Number,
		saturation: Schema.Number,
		brightness: Schema.Number,
		hex: Schema.String,
	}),
	message: Message,
	events: ColorPickerEvents,
	reads: { intl: I18n },
	restore: false,
}).make({
	init: () => ({ open: false, hue: 0, saturation: 0, brightness: 100, hex: '' }),
	update: ($, message) => {
		const picked = (next: { hue: number; saturation: number; brightness: number }) => {
			const value = hsvToHex(next.hue, next.saturation, next.brightness)
			return $.evolve({ ...next, hex: hexText(value) }).emit(ColorPickerEvents.Input({ value }))
		}
		const { hue, saturation, brightness } = $.model
		return Message.match(message, {
			Opened: () =>
				$.props.disabled === true || $.model.open
					? $.model
					: $.evolve({
							open: true,
							...(hexToHsv($.props.value) ?? { hue, saturation, brightness }),
							hex: hexText($.props.value),
						}).emit(ColorPickerEvents.Focus()),
			Closed: () =>
				$.model.open
					? $.evolve({ open: false }).emit(ColorPickerEvents.Change({ value: $.props.value }))
					: $.model,
			Moved: (next) => picked({ hue, ...next }),
			PressedFieldKey: ({ key, shift }) => {
				const step = shift ? 10 : 2
				const moves: Record<string, Partial<Record<'saturation' | 'brightness', number>>> = {
					ArrowLeft: { saturation: clamp(saturation - step, 0, 100) },
					ArrowRight: { saturation: clamp(saturation + step, 0, 100) },
					ArrowUp: { brightness: clamp(brightness + step, 0, 100) },
					ArrowDown: { brightness: clamp(brightness - step, 0, 100) },
				}
				const move = moves[key]
				return move === undefined ? $.model : picked({ hue, saturation, brightness, ...move })
			},
			SlidHue: (next) => picked({ saturation, brightness, ...next }),
			TypedHex: ({ text }) => $.evolve({ hex: text }),
			CommittedHex: () => {
				const value = `#${$.model.hex.trim().replace('#', '').toLowerCase()}`
				const hsv = hexToHsv(value)
				return hsv === undefined
					? $.evolve({ hex: hexText($.props.value) })
					: $.evolve({ ...hsv, hex: hexText(value) }).emit(ColorPickerEvents.Input({ value }))
			},
		})
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const { label, value } = h.props
		const disabled = h.props.disabled === true
		return Popover(h, {
			props: {
				open: model.open,
				side: 'bottom',
				align: 'start',
				sideOffset: 8,
				collisionPadding: 8,
			},
			onEmit: {
				RequestedOpen: () => Message.Opened(),
				RequestedClose: () => Message.Closed(),
				Settled: () => undefined,
			},
			view: (popover) =>
				h.span.class('contents').children(
					Tooltip(h, {
						text: label,
						trigger: popover
							.trigger({ element: h.button.attr('type', 'button'), disabled })
							.attr('aria-label', label)
							.class(
								'relative flex shrink-0 cursor-pointer items-center justify-center rounded-xl border-0 bg-transparent p-0 transition-[filter,box-shadow] hover:brightness-125 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-shadow disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:brightness-100',
								h.props.size === 'sm' ? 'size-8' : 'size-9',
							)
							.children(
								h.span
									.class('size-full rounded-xl border border-solid border-surface-5')
									.style({ backgroundColor: value }),
							),
					}),
					popover.portal(h.div)?.children(
						popover.positioner(h.div.key('positioner').class('z-[9999]')).children(
							popover
								.popup(
									h.div.class(
										'floating-expand data-[side=top]:[--floating-expand-origin:bottom] isolate m-0 w-56 rounded-[14px] border-0 bg-surface-3 p-3 text-primary shadow-lg outline-none ring-1 ring-surface-5',
									),
								)
								.attrs({ role: 'dialog', 'aria-label': label })
								.children(
									h.div
										.key('field')
										.attrs({
											role: 'group',
											tabindex: '0',
											'aria-label': intl.formatMessage(messages.saturationAndBrightness, { label }),
										})
										.class(
											'relative h-36 w-full touch-none select-none rounded-lg outline-none focus-visible:ring-4 focus-visible:ring-brand-shadow',
										)
										.style({
											backgroundImage:
												'linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent)',
											backgroundColor: `hsl(${model.hue}, 100%, 50%)`,
										})
										.onMount(FieldDrag({}).pipe(Mount.map((next) => Message.Moved(next))))
										.on('keydown', ({ key, shift }) =>
											key.startsWith('Arrow') ? Message.PressedFieldKey({ key, shift }) : undefined,
										)
										.children(
											h.span
												.class(
													'pointer-events-none absolute size-[1.125rem] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-solid border-white shadow-[0_0_0_1px_rgb(0_0_0_/_40%)]',
												)
												.style({
													left: `${model.saturation}%`,
													top: `${100 - model.brightness}%`,
												}),
										),
									h.input
										.key('hue')
										.attrs({
											type: 'range',
											min: '0',
											max: '360',
											step: '1',
											value: String(Math.round(model.hue)),
											'aria-label': intl.formatMessage(messages.hue, { label }),
										})
										.class('color-picker-hue-slider relative z-10 h-5 w-full')
										.on('input', ({ value: next }) => Message.SlidHue({ hue: Number(next) })),
									InputFrame(h, {
										appearance: 'surface',
										size: 'standard',
										leading: [
											h.span.class('text-secondary').attr('aria-hidden', 'true').children('#'),
										],
										children: [
											h.input
												.attrs({
													value: model.hex,
													maxlength: '6',
													spellcheck: 'false',
													'aria-label': intl.formatMessage(messages.hexValue, { label }),
												})
												.class(
													'w-full min-w-0 appearance-none border-0 bg-transparent p-0 text-base font-medium uppercase shadow-none outline-none focus:ring-0',
												)
												.on('input', ({ value: text }) => Message.TypedHex({ text }))
												.on('keydown', ({ key }) =>
													key === 'Enter' ? Message.CommittedHex() : undefined,
												)
												.on('blur', Message.CommittedHex()),
										],
									})
										.key('hex')
										.class('w-full'),
								),
						),
					),
				),
		})
	},
})
