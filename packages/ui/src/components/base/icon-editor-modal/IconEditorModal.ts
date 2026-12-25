import '../Avatar.css'
import './IconEditorModal.css'

import { IconConfig } from '@amberite/contracts/engine'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import SaveIcon from '@modrinth/assets/icons/save.svg?view'
import SpinnerIcon from '@modrinth/assets/icons/spinner.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { defineMessages } from '../../../composables/i18n.ts'
import { I18n } from '../../../providers/i18n.ts'
import { commonMessages } from '../../../utils/common-messages.ts'
import { Tooltip } from '../../floating/Tooltip.ts'
import { NewModal } from '../../modal/NewModal.ts'
import { Button } from '../buttons/Button.ts'
import {
	backgroundOptions,
	DEFAULT_BACKGROUND_ID,
	DEFAULT_SYMBOL_ID,
	RANDOM_CONFIG_BLACKLIST,
	type SymbolOption,
	symbolOptions,
} from './editor-catalog.ts'
import { iconBackgroundStyle } from './generated-icon.ts'
import type { IconBackground } from './types.ts'

const messages = defineMessages({
	title: { id: 'instance.icon-editor.title', defaultMessage: 'Icon editor' },
	background: { id: 'instance.icon-editor.background', defaultMessage: 'Background' },
	symbol: { id: 'instance.icon-editor.symbol', defaultMessage: 'Symbol' },
	surpriseMe: { id: 'instance.icon-editor.surprise-me', defaultMessage: 'Randomize' },
	recents: { id: 'instance.icon-editor.recents', defaultMessage: 'Recents' },
	description: {
		id: 'instance.icon-editor.description',
		defaultMessage: 'Mix and match elements to create a custom icon.',
	},
	saveIcon: { id: 'instance.icon-editor.save', defaultMessage: 'Save icon' },
})

const Selection = Schema.Struct({ background: Schema.String, symbol: Schema.String })
type Selection = typeof Selection.Type

const Scroller = Schema.Struct({
	left: Schema.Boolean,
	right: Schema.Boolean,
	dragging: Schema.Boolean,
})
type Scroller = typeof Scroller.Type

const Message = UiSchema.TaggedEnum({
	Picked: { background: Schema.String, symbol: Schema.String },
	ClickedSave: {},
	ClickedCancel: {},
	Hid: {},
	AfterHid: {},
	MovedBackgrounds: { scroller: Scroller },
})

export const IconEditorModalEvents = UiSchema.TaggedEnum({
	/** Save `config`, drawn from `symbolAsset`. The parent closes it once saved. */
	Save: { config: IconConfig, symbolAsset: Schema.String },
	/** The user closed it. A parent sets `open` false. */
	Hide: {},
})

const backgroundOf = (background: IconBackground | undefined) =>
	background?.type === 'linear-top-down-gradient'
		? backgroundOptions.find(
				(option) =>
					option.background.top_color === background.top_color &&
					option.background.bottom_color === background.bottom_color,
			)
		: undefined

const symbolOf = (symbol: string) => symbolOptions.find((option) => option.id === symbol)

const selectionOf = (config: IconConfig | null): Selection => ({
	background: backgroundOf(config?.background)?.id ?? DEFAULT_BACKGROUND_ID,
	symbol: symbolOf(config?.symbol ?? '')?.id ?? DEFAULT_SYMBOL_ID,
})

const optionsOf = (selection: Selection) => ({
	background:
		backgroundOptions.find((option) => option.id === selection.background) ?? backgroundOptions[0],
	symbol: symbolOf(selection.symbol) ?? symbolOptions[0],
})

/** A random pairing that changes both the background and the symbol. */
const randomPick = (current: Selection): Selection | undefined => {
	const pairs = backgroundOptions.flatMap((background) =>
		background.id === current.background
			? []
			: symbolOptions
					.filter(
						(symbol: SymbolOption) =>
							!symbol.excludeFromRandomization &&
							symbol.id !== current.symbol &&
							!RANDOM_CONFIG_BLACKLIST.some(
								(pair) => pair.background === background.id && pair.symbol === symbol.id,
							),
					)
					.map((symbol) => ({ background: background.id, symbol: symbol.id })),
	)
	return pairs[Math.floor(Math.random() * pairs.length)]
}

/** A random generated icon, drawn from `symbolAsset`, that differs from `current` in both parts. */
export const randomIcon = (current: IconConfig | null) => {
	const pick = randomPick(selectionOf(current))
	if (pick === undefined) return undefined
	const { background, symbol } = optionsOf(pick)
	return {
		config: { background: { ...background.background }, symbol: symbol.id },
		symbolAsset: symbol.asset,
	}
}

const backgroundKey = (background: IconBackground) =>
	background.type === 'color'
		? `color-${background.value}`
		: `gradient-${background.top_color}-${background.bottom_color}`

// Scrolls the backgrounds row by wheel and by dragging, and reports its edge shadows. A drag
// swallows the click that ends it, before the App's own click listener sees it.
export const ScrollBackgrounds = Mount.makeStream(
	'IconEditorBackgrounds',
	{},
	(scroller: HTMLElement) =>
		Stream.callback<Scroller>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					let dragging = false
					let pointerId: number | null = null
					let capture: Element | null = null
					let startX = 0
					let startScroll = 0
					const report = () =>
						Queue.offerUnsafe(queue, {
							left: scroller.scrollLeft > 0,
							right: scroller.scrollLeft < scroller.scrollWidth - scroller.clientWidth - 1,
							dragging,
						})
					const swallowClick = (event: MouseEvent) => {
						if (!(event.target instanceof Node) || !scroller.contains(event.target)) return
						event.preventDefault()
						event.stopPropagation()
					}
					const wheel = (event: WheelEvent) => {
						if (scroller.scrollWidth <= scroller.clientWidth) return
						const delta =
							Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
						const next = Math.max(
							0,
							Math.min(scroller.scrollLeft + delta, scroller.scrollWidth - scroller.clientWidth),
						)
						if (next === scroller.scrollLeft) return
						event.preventDefault()
						scroller.scrollLeft = next
					}
					const down = (event: PointerEvent) => {
						if (event.pointerType === 'touch' || event.button !== 0) return
						pointerId = event.pointerId
						startX = event.clientX
						startScroll = scroller.scrollLeft
						capture =
							event.target instanceof Element
								? (event.target.closest('button') ?? scroller)
								: scroller
						capture.setPointerCapture(event.pointerId)
					}
					const move = (event: PointerEvent) => {
						if (event.pointerId !== pointerId) return
						const distance = event.clientX - startX
						if (!dragging && Math.abs(distance) < 4) return
						if (!dragging) {
							dragging = true
							report()
						}
						event.preventDefault()
						scroller.scrollLeft = startScroll - distance
					}
					const finish = (event: PointerEvent) => {
						if (event.pointerId !== pointerId) return
						if (capture?.hasPointerCapture(event.pointerId))
							capture.releasePointerCapture(event.pointerId)
						pointerId = null
						capture = null
						if (!dragging) return
						dragging = false
						report()
						window.addEventListener('click', swallowClick, { capture: true, once: true })
						setTimeout(() => window.removeEventListener('click', swallowClick, true), 0)
					}
					const observer = new ResizeObserver(report)
					observer.observe(scroller)
					scroller.addEventListener('scroll', report, { passive: true })
					scroller.addEventListener('wheel', wheel, { passive: false })
					scroller.addEventListener('pointerdown', down)
					scroller.addEventListener('pointermove', move)
					scroller.addEventListener('pointerup', finish)
					scroller.addEventListener('pointercancel', finish)
					return () => {
						observer.disconnect()
						scroller.removeEventListener('scroll', report)
						scroller.removeEventListener('wheel', wheel)
						scroller.removeEventListener('pointerdown', down)
						scroller.removeEventListener('pointermove', move)
						scroller.removeEventListener('pointerup', finish)
						scroller.removeEventListener('pointercancel', finish)
						window.removeEventListener('click', swallowClick, true)
					}
				}),
				(cleanup) => Effect.sync(cleanup),
			),
		).pipe(
			Stream.changesWith(
				(a, b) => a.left === b.left && a.right === b.right && a.dragging === b.dragging,
			),
		),
)

/**
 * Makes an instance icon from a background and a symbol. The parent owns `open`, saves on `Save`
 * with `saving` set, and sets `open` false once saved or on `Hide`. It opens on `config`.
 */
export const IconEditorModal = Html.component({
	name: 'IconEditorModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		config: Schema.NullOr(IconConfig),
		recents: Schema.Array(IconConfig),
		saving: Schema.Boolean,
	}),
	model: Schema.Struct({ picked: Schema.NullOr(Selection), scroller: Scroller }),
	message: Message,
	events: IconEditorModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ picked: null, scroller: { left: false, right: false, dragging: false } }),
	update: ($, message) =>
		Message.match(message, {
			Picked: ({ background, symbol }) => $.evolve({ picked: { background, symbol } }),
			ClickedSave: () => {
				const { background, symbol } = optionsOf($.model.picked ?? selectionOf($.props.config))
				return $.emit(
					IconEditorModalEvents.Save({
						config: { background: { ...background.background }, symbol: symbol.id },
						symbolAsset: symbol.asset,
					}),
				)
			},
			ClickedCancel: () => $.emit(IconEditorModalEvents.Hide()),
			Hid: () => $.emit(IconEditorModalEvents.Hide()),
			AfterHid: () => $.evolve({ picked: null }),
			MovedBackgrounds: ({ scroller }) => $.evolve({ scroller }),
		}),
	view: (h, model) => {
		const { open, config, recents, saving } = h.props
		const { formatMessage } = h.reads.intl
		const selection = model.picked ?? selectionOf(config)
		const selected = optionsOf(selection)
		const selectedStyle = iconBackgroundStyle(selected.background.background)
		const vanillaStart = symbolOptions.findIndex((option) => option.category === 'vanilla')
		const visibleRecents = recents.filter(
			(recent) => backgroundOf(recent.background) && symbolOf(recent.symbol),
		)
		const preview = (size: string) =>
			h.span
				.key(size)
				.class('avatar no-shadow shrink-0')
				.style({ '--_size': size, ...selectedStyle })
				.children(h.img.attrs({ src: selected.symbol.asset, alt: '' }))
		const check = h.span
			.class(
				'absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full bg-white/80 text-black',
			)
			.children(CheckIcon(h).class('size-4'))
		const shadow = (side: 'left' | 'right', shown: boolean) =>
			h.div
				.key(`shadow-${side}`)
				.class(
					`icon-backgrounds-shadow-${side} pointer-events-none absolute bottom-0 top-0 z-10 w-8 bg-surface-2 transition-opacity duration-200`,
					side === 'left' ? '-left-0.5' : 'right-0',
					shown ? 'opacity-100' : 'opacity-0',
				)

		return NewModal(h, {
			props: {
				open,
				header: formatMessage(messages.title),
				width: '928px',
				maxWidth: '928px',
				noPadding: true,
				actionsDivider: true,
				hasActions: true,
				disableClose: saving,
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.AfterHid() },
			slots: {
				body: h.div.class('flex h-[552px] max-h-[calc(100dvh-17rem)] min-h-0').children(
					h.aside
						.class(
							'flex w-[244px] shrink-0 flex-col gap-4 overflow-y-auto border-0 border-r border-solid border-surface-5 p-6',
						)
						.children(
							h.div
								.class(
									'flex w-full flex-col items-center gap-3.5 rounded-[20px] border border-solid border-surface-4 bg-surface-2 p-5',
								)
								.children(
									preview('132px'),
									h.div
										.class('flex items-center gap-2.5')
										.children(preview('40px'), preview('30px'), preview('20px')),
								),
							Button(h)
								.class('w-full')
								.on('click', () => {
									const pick = randomPick(selection)
									return pick && Message.Picked(pick)
								})
								.children(RefreshCwIcon(h), formatMessage(messages.surpriseMe)),
							visibleRecents.length > 0 &&
								h.div
									.key('recents')
									.class('flex flex-col gap-2.5')
									.children(
										h.span
											.class('font-semibold text-contrast')
											.children(formatMessage(messages.recents)),
										h.div.class('grid grid-cols-4 gap-3').children(
											visibleRecents.map((recent, index) =>
												h.button
													.key(`${backgroundKey(recent.background)}-${recent.symbol}`)
													.attrs({
														type: 'button',
														'aria-label': `${formatMessage(messages.recents)} ${index + 1}`,
													})
													.class(
														'icon-outline relative size-10 cursor-pointer overflow-hidden rounded-xl border-0 p-0 transition-transform hover:scale-105',
													)
													.on('click', Message.Picked(selectionOf(recent)))
													.children(
														h.div
															.class('size-full overflow-hidden')
															.style(iconBackgroundStyle(recent.background))
															.children(
																h.img.class('size-full select-none object-cover').attrs({
																	src: symbolOf(recent.symbol)?.asset ?? '',
																	alt: '',
																	draggable: 'false',
																}),
															),
													),
											),
										),
									),
						),
					h.div.class('min-w-0 flex-1 overflow-y-auto bg-surface-2').children(
						h.section.class('border-0 border-b border-solid border-surface-5 p-4').children(
							h.h3
								.class('m-0 mb-3 text-lg font-semibold text-contrast')
								.children(formatMessage(messages.background)),
							h.div.class('relative').children(
								shadow('left', model.scroller.left),
								h.div
									.key('backgrounds')
									.class(
										'flex w-full select-none gap-2.5 overflow-x-auto overflow-y-hidden pb-2 pr-6',
										model.scroller.dragging && 'icon-backgrounds-grabbing',
									)
									.onMount(
										ScrollBackgrounds({}).pipe(
											Mount.map((scroller) => Message.MovedBackgrounds({ scroller })),
										),
									)
									.children(
										backgroundOptions.map((option) => {
											const isSelected = option.id === selection.background
											return h.button
												.key(option.id)
												.attrs({
													type: 'button',
													'aria-label': formatMessage(option.name),
													'aria-pressed': isSelected ? 'true' : 'false',
												})
												.class(
													'icon-option icon-outline relative aspect-square w-[calc((100%_-_3.125rem)/6)] shrink-0 cursor-pointer rounded-[20px] border-0 p-0',
													isSelected && 'icon-outline-selected',
												)
												.style(iconBackgroundStyle(option.background))
												.on(
													'click',
													Message.Picked({ background: option.id, symbol: selection.symbol }),
												)
												.children(isSelected && check)
										}),
									),
								shadow('right', model.scroller.right),
							),
						),
						h.section.class('p-4').children(
							h.h3
								.class('m-0 mb-3 text-lg font-semibold text-contrast')
								.children(formatMessage(messages.symbol)),
							h.div.class('grid grid-cols-6 gap-2.5').children(
								symbolOptions.flatMap((option, index) => {
									const isSelected = option.id === selection.symbol
									const name = formatMessage(option.name)
									const button = Tooltip(h, {
										key: option.id,
										text: name,
										delay: 500,
										trigger: h.button
											.attrs({
												type: 'button',
												'aria-label': name,
												'aria-pressed': isSelected ? 'true' : 'false',
											})
											.class(
												'icon-option icon-outline relative aspect-square w-full cursor-pointer overflow-hidden rounded-[20px] border-0 bg-transparent p-0',
												isSelected && 'icon-outline-selected',
											)
											.on(
												'click',
												Message.Picked({ background: selection.background, symbol: option.id }),
											)
											.children(
												h.img.class('size-full object-cover').attrs({ src: option.asset, alt: '' }),
												isSelected && check,
											),
									})
									return index === vanillaStart
										? [
												h.hr
													.key('vanilla')
													.class(
														'col-span-6 mx-1 my-2.5 w-full border-0 border-t border-solid border-surface-5',
													),
												button,
											]
										: [button]
								}),
							),
						),
					),
				),
				actions: h.div
					.class('flex items-center justify-between gap-4 px-2')
					.children(
						h.div
							.class('flex min-w-0 items-center gap-2 text-primary')
							.children(
								InfoIcon(h).class('size-6 shrink-0 text-blue'),
								h.span.children(formatMessage(messages.description)),
							),
						h.div
							.class('flex shrink-0 items-center gap-2')
							.children(
								Button(h, { type: 'outlined', disabled: saving })
									.on('click', Message.ClickedCancel())
									.children(XIcon(h), formatMessage(commonMessages.cancelButton)),
								Button(h, { type: 'colored', color: 'brand', disabled: saving })
									.on('click', Message.ClickedSave())
									.children(
										saving ? SpinnerIcon(h).key('spinner') : SaveIcon(h).key('save'),
										formatMessage(messages.saveIcon),
									),
							),
					),
			},
		})
	},
})
