import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import ChevronDownIcon from '@modrinth/assets/icons/chevron-down.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { defineMessages } from '../../composables/i18n.ts'
import { type Icon, IconSchema } from '../../icons/Icon.ts'
import { I18n } from '../../providers/i18n.ts'
import { Collapsible } from '../base/Collapsible.ts'
import { filterChipClass, filterChipHover, filterChipTone } from './FilterChip.ts'

const messages = defineMessages({
	showOptions: { id: 'browse.filters.show-options', defaultMessage: 'Show {option} options' },
	hideOptions: { id: 'browse.filters.hide-options', defaultMessage: 'Hide {option} options' },
})

export const NestedFilterOption = Schema.Struct({
	value: Schema.String,
	label: Schema.String,
	icon: Schema.optional(IconSchema),
	/** Narrower options. Picking the option itself stands for all of them. */
	options: Schema.optional(
		Schema.Array(Schema.Struct({ value: Schema.String, label: Schema.String })),
	),
})
export type NestedFilterOption = typeof NestedFilterOption.Type

export const NestedFilterChipsEvents = UiSchema.TaggedEnum({
	Changed: { values: Schema.Array(Schema.String) },
})

const Message = UiSchema.TaggedEnum({
	ToggledOption: { value: Schema.String },
	ToggledNested: { parent: Schema.String, value: Schema.String },
	ToggledPanel: { value: Schema.String },
})

const nestedValues = (option: NestedFilterOption) =>
	(option.options ?? []).map((nested) => nested.value)

/** How many of an option's narrower options are on: all of them while it is picked itself. */
const nestedCount = (option: NestedFilterOption, selected: ReadonlyArray<string>) => {
	const values = nestedValues(option)
	return selected.includes(option.value)
		? values.length
		: values.filter((value) => selected.includes(value)).length
}

const toggleOption = (option: NestedFilterOption, selected: ReadonlyArray<string>) => {
	const family = [option.value, ...nestedValues(option)]
	const others = selected.filter((value) => !family.includes(value))
	return family.some((value) => selected.includes(value)) ? others : [...others, option.value]
}

const toggleNested = (
	parent: NestedFilterOption,
	nested: string,
	selected: ReadonlyArray<string>,
) => {
	if (selected.includes(parent.value)) {
		return [
			...selected.filter((value) => value !== parent.value),
			...nestedValues(parent).filter((value) => value !== nested),
		]
	}
	return selected.includes(nested)
		? selected.filter((value) => value !== nested)
		: [...selected, nested]
}

/**
 * Filter chips where one can unfold into narrower ones, such as a content type into its kinds. The
 * owner keeps `selected` and applies `Changed`. With `exclude`, picking filters the option out.
 */
export const NestedFilterChips = Html.component({
	name: 'NestedFilterChips',
	props: Schema.Struct({
		options: Schema.Array(NestedFilterOption),
		selected: Schema.Array(Schema.String),
		exclude: Schema.optional(Schema.Boolean),
	}),
	model: Schema.Struct({ unfolded: Schema.NullOr(Schema.String) }),
	message: Message,
	events: NestedFilterChipsEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ unfolded: null }),
	update: {
		ToggledOption: ($, { value }) => {
			const option = $.props.options.find((each) => each.value === value)
			return option === undefined
				? $.model
				: $.emit(
						NestedFilterChipsEvents.Changed({ values: toggleOption(option, $.props.selected) }),
					)
		},
		ToggledNested: ($, { parent, value }) => {
			const option = $.props.options.find((each) => each.value === parent)
			return option === undefined
				? $.model
				: $.emit(
						NestedFilterChipsEvents.Changed({
							values: toggleNested(option, value, $.props.selected),
						}),
					)
		},
		ToggledPanel: ($, { value }) =>
			$.evolve({ unfolded: $.model.unfolded === value ? null : value }),
	},
	view: (h, model) => {
		const { options, selected, exclude = false } = h.props
		const on = exclude ? 'excluded' : 'included'
		const mark = (active: boolean, icon?: Icon) => {
			const shown = active ? (exclude ? BanIcon : CheckIcon) : exclude ? BanIcon : icon
			return shown?.(h)
				.class('size-4 shrink-0', !active && 'text-secondary')
				.attr('aria-hidden', 'true')
		}
		const text = (label: string, active: boolean) =>
			h.span.class('truncate', exclude && active && 'line-through').children(label)
		const chip = (value: string, active: boolean) =>
			h.button
				.key(value)
				.attrs({ type: 'button', 'aria-pressed': active ? 'true' : 'false' })
				.class(
					filterChipClass,
					'cursor-pointer transition-colors duration-150',
					active ? filterChipTone[on] : `${filterChipTone.off} ${filterChipHover.off}`,
				)

		const parent = (option: NestedFilterOption) => {
			const nested = option.options ?? []
			const all = selected.includes(option.value)
			const count = nestedCount(option, selected)
			const state = count > 0 ? on : 'off'
			const unfolded = model.unfolded === option.value
			return h.div
				.key(option.value)
				.class('contents')
				.children(
					h.span
						.class(
							'inline-flex h-7 max-w-full items-stretch overflow-hidden rounded-lg border border-solid text-sm font-semibold transition-colors duration-150',
							filterChipTone[state],
						)
						.children(
							h.button
								.attrs({
									type: 'button',
									'aria-pressed': all ? 'true' : count > 0 ? 'mixed' : 'false',
								})
								.class(
									'flex min-w-0 cursor-pointer items-center gap-1.5 border-none bg-transparent py-0 pl-2 pr-1.5 text-inherit transition-[background-color] duration-150',
									filterChipHover[state],
								)
								.on('click', Message.ToggledOption({ value: option.value }))
								.children(
									mark(count > 0, option.icon),
									text(option.label, all),
									!all &&
										count > 0 &&
										h.span
											.class('shrink-0 tabular-nums opacity-80')
											.children(`${count}/${nested.length}`),
								),
							h.button
								.attrs({
									type: 'button',
									'aria-expanded': unfolded ? 'true' : 'false',
									'aria-label': h.reads.intl.formatMessage(
										unfolded ? messages.hideOptions : messages.showOptions,
										{ option: option.label },
									),
								})
								.class(
									'grid w-7 shrink-0 cursor-pointer place-items-center border-0 border-l border-solid border-inherit bg-transparent p-0 transition-[background-color] duration-150',
									count > 0 ? 'text-inherit' : 'text-secondary',
									filterChipHover[state],
								)
								.on('click', Message.ToggledPanel({ value: option.value }))
								.children(
									ChevronDownIcon(h)
										.class('size-4 transition-transform', unfolded && 'rotate-180')
										.attr('aria-hidden', 'true'),
								),
						),
					// Folded, it would still break the row of chips.
					h.div.class('-mt-1.5 basis-full has-[>:empty]:hidden').children(
						Collapsible(h, {
							key: option.value,
							props: {
								collapsed: !unfolded,
								unmountFolded: true,
								durationMs: 200,
								fade: true,
								class: 'pb-1 pl-3 pt-1.5',
							},
							slots: {
								body: h.div
									.attrs({ role: 'group', 'aria-label': option.label })
									.class(
										'flex flex-wrap gap-1.5 border-0 border-l-2 border-solid border-surface-5 py-0.5 pl-3',
									)
									.children(
										nested.map(({ value, label }) => {
											const active = all || selected.includes(value)
											return chip(value, active)
												.on('click', Message.ToggledNested({ parent: option.value, value }))
												.children(active && mark(true), text(label, active))
										}),
									),
							},
						}),
					),
				)
		}

		return h.div.class('flex flex-wrap gap-1.5').children(
			options.map((option) => {
				if ((option.options ?? []).length > 0) return parent(option)
				const active = selected.includes(option.value)
				return chip(option.value, active)
					.on('click', Message.ToggledOption({ value: option.value }))
					.children(mark(active, option.icon), text(option.label, active))
			}),
		)
	},
})
