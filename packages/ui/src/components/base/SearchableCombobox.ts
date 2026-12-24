import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import EyeIcon from '@modrinth/assets/icons/eye.svg?view'
import EyeOffIcon from '@modrinth/assets/icons/eye-off.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { I18n } from '../../providers/i18n.ts'
import { FloatingMenu } from '../floating/FloatingMenu.ts'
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
 * A dropdown of choices with a search box, as the old creation flow's game version pick. The
 * options narrow by their label as the user types. `footer` adds a link-like button under the
 * list, with an eye icon that is struck out while `footer.on`.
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
			}),
		),
		value: Schema.NullOr(Schema.String),
		placeholder: Schema.String,
		searchPlaceholder: Schema.String,
		emptyLabel: Schema.String,
		footer: Schema.optional(Schema.Struct({ label: Schema.String, on: Schema.Boolean })),
		disabled: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({ open: Schema.Boolean, search: Schema.String }),
	message: Message,
	events: SearchableComboboxEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ open: false, search: '' }),
	update: {
		ChangedOpen: ($, { open }) => $.set({ open, search: '' }),
		Searched: ($, { text }) => $.evolve({ search: text }),
		Picked: ($, { value }) =>
			$.set({ open: false, search: '' }).emit(SearchableComboboxEvents.Selected({ value })),
		ClickedFooter: ($) => $.emit(SearchableComboboxEvents.FooterClicked()),
	},
	view: (h, model) => {
		const { options, value, footer } = h.props
		const query = model.search.trim().toLowerCase()
		const shown = options.filter((option) => option.label.toLowerCase().includes(query))
		const selected = options.find((option) => option.value === value)
		return FloatingMenu(h, {
			props: {
				align: 'start',
				open: model.open,
				disabled: h.props.disabled === true,
				class:
					'button-frame--base relative inline-flex h-9 w-full min-w-0 cursor-pointer items-center justify-between gap-2 overflow-hidden rounded-xl border-0 bg-button-bg px-3 text-left text-base font-medium text-contrast transition-[filter] duration-150 hover:brightness-(--hover-brightness) active:translate-y-px',
				panelClass: 'w-(--anchor-width) min-w-64',
			},
			onEmit: {
				Opened: () => Message.ChangedOpen({ open: true }),
				Closed: () => Message.ChangedOpen({ open: false }),
			},
			slots: {
				default: [
					h.span
						.class('flex min-w-0 items-center gap-2')
						.children(
							h.span
								.class(
									'min-w-0 truncate leading-tight',
									selected === undefined ? 'font-medium text-secondary opacity-70' : 'font-medium',
								)
								.children(selected?.label ?? h.props.placeholder),
							PaperChannelBadge(h, { intl: h.reads.intl, channel: selected?.channel, affix: true }),
						),
					ChevronLeftIcon(h).class('size-5 shrink-0 -rotate-90'),
				],
				popper: h.div.class('flex flex-col').children(
					h.div.class('p-1').children(
						Input(h, {
							key: 'search',
							value: model.search,
							onInput: (text) => Message.Searched({ text: String(text ?? '') }),
							icon: SearchIcon,
							type: 'text',
							placeholder: h.props.searchPlaceholder,
							autocomplete: 'off',
							appearance: 'button',
						}),
					),
					shown.length === 0
						? h.p.class('m-0 p-4 text-center text-sm text-secondary').children(h.props.emptyLabel)
						: h.div.class('flex max-h-64 flex-col gap-0.5 overflow-y-auto p-1').children(
								shown.map((option) =>
									h.button
										.key(option.value)
										.attr('type', 'button')
										.attr('role', 'option')
										.attr('aria-selected', option.value === value ? 'true' : 'false')
										.class(
											'flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-md border-0 px-3 py-2 text-left font-medium text-contrast hover:bg-button-bg',
											option.value === value ? 'bg-button-bg' : 'bg-transparent',
										)
										.on('click', Message.Picked({ value: option.value }))
										.children(
											h.span
												.class('flex min-w-0 items-center gap-2')
												.children(
													h.span.class('min-w-0 truncate').children(option.label),
													PaperChannelBadge(h, { intl: h.reads.intl, channel: option.channel }),
												),
											option.value === value && CheckIcon(h).class('size-4 shrink-0'),
										),
								),
							),
					footer !== undefined &&
						h.button
							.key('footer')
							.attr('type', 'button')
							.class(
								'flex w-full cursor-pointer items-center justify-center gap-1.5 border-0 border-t border-solid border-surface-5 bg-transparent py-3 text-center text-sm font-semibold text-secondary transition-colors hover:text-contrast',
							)
							.on('click', Message.ClickedFooter())
							.children(
								footer.on ? EyeOffIcon(h).class('size-4') : EyeIcon(h).class('size-4'),
								footer.label,
							),
				),
			},
		})
	},
})
