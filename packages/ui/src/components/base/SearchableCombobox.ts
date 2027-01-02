import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Combobox } from 'effect/ui/kit'

import { I18n } from '../../providers/i18n.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { ComboboxFooter } from './Combobox.ts'
import { Input } from './inputs/Input.ts'
import { PaperChannelBadge } from './PaperChannelBadge.ts'

const Message = UiSchema.TaggedEnum({
	ChangedOpen: { open: Schema.Boolean },
	Searched: { text: Schema.String },
	Picked: { value: Schema.String },
	ClickedFooter: {},
})

export const SearchableComboboxEvents = UiSchema.TaggedEnum({
	Selected: { value: Schema.String },
	FooterClicked: {},
})

/**
 * A text field showing the picked choice that lists all of them when pressed, the old `Combobox`
 * with `searchable`. Typing narrows the list by label, detail and keywords. `footer` adds a
 * link-like button under the list, with an eye icon that is struck out while `footer.on`.
 */
export const SearchableCombobox = Html.component({
	name: 'SearchableCombobox',
	props: Schema.Struct({
		options: Schema.Array(
			Schema.Struct({
				value: Schema.String,
				label: Schema.String,
				/** Marks a Paper build that is not stable. */
				channel: Schema.optional(Schema.Literals(['ALPHA', 'BETA'])),
				/** A small picture before the label, such as a flag. */
				image: Schema.optional(Schema.String),
				/** Fainter text after the label. */
				detail: Schema.optional(Schema.String),
				/** Short text at the row's end, which `tooltip` explains. */
				trailing: Schema.optional(Schema.Struct({ text: Schema.String, tooltip: Schema.String })),
				/** Other words that typing finds it by. */
				keywords: Schema.optional(Schema.Array(Schema.String)),
			}),
		),
		value: Schema.NullOr(Schema.String),
		placeholder: Schema.String,
		emptyLabel: Schema.String,
		/** Names the field, when no label beside it does. */
		label: Schema.optional(Schema.String),
		footer: Schema.optional(Schema.Struct({ label: Schema.String, on: Schema.Boolean })),
		disabled: Schema.optional(Schema.Boolean),
	}),
	/** `search` is what was typed since the list opened, null before that. */
	model: Schema.Struct({ open: Schema.Boolean, search: Schema.NullOr(Schema.String) }),
	message: Message,
	events: SearchableComboboxEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ open: false, search: null }),
	update: {
		ChangedOpen: ($, { open }) => $.set({ open, search: null }),
		Searched: ($, { text }) => $.set({ open: true, search: text }),
		Picked: ($, { value }) =>
			$.set({ open: false, search: null }).emit(SearchableComboboxEvents.Selected({ value })),
		ClickedFooter: ($) => $.emit(SearchableComboboxEvents.FooterClicked()),
	},
	view: (h, model) => {
		const { options, value, footer, placeholder, emptyLabel, disabled = false } = h.props
		const intl = h.reads.intl
		const query = model.search?.trim().toLowerCase() ?? ''
		const selected = options.find((option) => option.value === value)
		// While the list is open the picked label is only the placeholder, so that typing replaces it.
		const text = model.search ?? (model.open ? '' : (selected?.label ?? ''))
		return Combobox(h, {
			key: 'list',
			props: {
				open: model.open,
				value: null,
				inputValue: text,
				items: options.filter(({ label, detail = '', keywords = [] }) =>
					[label, detail, ...keywords].some((text) => text.toLowerCase().includes(query)),
				),
				filter: 'none',
				disabled,
				side: 'bottom',
				align: 'start',
				sideOffset: 8,
				collisionPadding: 8,
			},
			onEmit: {
				RequestedOpen: () => Message.ChangedOpen({ open: true }),
				RequestedClose: () => Message.ChangedOpen({ open: false }),
				Picked: ({ value: picked }) =>
					typeof picked === 'string' ? Message.Picked({ value: picked }) : undefined,
				// Only typing changes the text. The list also clears it once closed, which must not reopen it.
				RequestedInputValue: ({ inputValue, reason }) =>
					reason === 'input-change' ? Message.Searched({ text: inputValue }) : undefined,
				Highlighted: () => undefined,
				Settled: () => undefined,
			},
			view: (combobox) =>
				h.div.class('relative w-full').children(
					combobox.inputGroup(h.div).children(
						Input(h, {
							key: 'search',
							value: text,
							disabled,
							type: 'text',
							placeholder: selected?.label ?? placeholder,
							autocomplete: 'off',
							wrapperClass: 'w-full',
							inputAttrs: { 'aria-label': h.props.label },
							input: combobox.input,
							trailing: [
								combobox
									.trigger(h.button)
									.attrs({ tabindex: '-1', 'aria-label': 'Toggle dropdown' })
									.class(
										'-m-2 flex size-7 shrink-0 cursor-pointer items-center justify-center border-none bg-transparent p-0 text-secondary disabled:cursor-not-allowed',
									)
									.children(
										ChevronLeftIcon(h)
											.attr('aria-hidden', 'true')
											.class(
												'pointer-events-none size-5 transition-transform duration-150',
												model.open && combobox.side !== 'top'
													? '[transform:rotate(90deg)]'
													: '[transform:rotate(-90deg)]',
											),
									),
							],
						}),
					),
					// The build's badge sits after the text the field shows.
					!model.open &&
						selected?.channel !== undefined &&
						h.div
							.attr('aria-hidden', 'true')
							.class(
								'pointer-events-none absolute inset-y-0 left-3 right-8 z-[1] flex items-center gap-2 font-medium',
							)
							.children(
								h.span.class('invisible min-w-0 truncate').children(selected.label),
								PaperChannelBadge(h, { intl, channel: selected.channel, affix: true }),
							),
					combobox
						.positioner(h.div.class('z-[100005] m-0 overflow-visible border-0 bg-transparent p-0'))
						.children(
							combobox
								.popup(
									h.div.class(
										'floating-expand data-[side=top]:[--floating-expand-origin:bottom] flex w-(--anchor-width) flex-col overflow-hidden rounded-xl border border-solid border-surface-5 bg-surface-4 shadow-2xl outline-none data-[side=top]:shadow-[0_-25px_50px_-12px_rgb(0,0,0,0.25)]',
									),
								)
								.children(
									combobox
										.empty(h.div)
										.children(
											text !== '' &&
												h.div.class('p-4 text-center text-sm text-secondary').children(emptyLabel),
										),
									combobox
										.list(h.div.class('flex max-h-[300px] flex-col overflow-y-auto'))
										.children(
											combobox.items.map((item) => {
												const picked = item.value === value
												const option = options.find((option) => option.value === item.value)
												return combobox
													.item({ element: h.div.key(item.value), value: item.value })
													.class(
														'flex cursor-pointer items-center gap-2.5 px-4 text-left font-semibold leading-tight transition-all duration-150',
														option?.detail === undefined ? 'py-3' : 'py-2',
														picked
															? 'bg-button-bgSelected text-button-textSelected'
															: 'bg-surface-4 text-primary hover:brightness-115 data-[highlighted]:brightness-115',
													)
													.children(
														option?.image !== undefined &&
															h.img
																.attrs({ src: option.image, alt: '', loading: 'lazy' })
																.class('h-4 w-6 shrink-0 rounded-sm object-cover'),
														h.span
															.class('flex min-w-0 flex-col')
															.children(
																h.span.class('truncate').children(item.label),
																option?.detail !== undefined &&
																	h.span
																		.class('truncate text-sm font-normal text-secondary')
																		.children(option.detail),
															),
														PaperChannelBadge(h, { intl, channel: option?.channel }),
														option?.trailing !== undefined &&
															Tooltip(h, {
																key: `trailing-${option.value}`,
																text: option.trailing.tooltip,
																delay: 0,
																// Out of the tab order: focus stays in the field while the list is open.
																trigger: h.a
																	.attr('tabindex', '-1')
																	.class('ml-auto shrink-0 font-normal tabular-nums text-secondary')
																	.children(option.trailing.text),
															}),
													)
											}),
										),
									footer !== undefined &&
										ComboboxFooter(h, { ...footer, onClick: Message.ClickedFooter() }),
								),
						),
				),
		})
	},
})
