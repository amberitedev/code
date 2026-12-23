import ArrowDownAZIcon from '@modrinth/assets/icons/arrow-down-a-z.svg?view'
import ArrowDownWideNarrowIcon from '@modrinth/assets/icons/arrow-down-wide-narrow.svg?view'
import ArrowUpNarrowWideIcon from '@modrinth/assets/icons/arrow-up-narrow-wide.svg?view'
import ArrowUpZAIcon from '@modrinth/assets/icons/arrow-up-z-a.svg?view'
import ClockArrowDownIcon from '@modrinth/assets/icons/clock-arrow-down.svg?view'
import ClockArrowUpIcon from '@modrinth/assets/icons/clock-arrow-up.svg?view'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntlFormatters } from '../../composables/i18n.ts'
import { SelectMenu } from './SelectMenu.ts'

const messages = defineMessages({
	alphabeticalAscending: {
		id: 'content.page-layout.sort.direction.alphabetical-ascending',
		defaultMessage: 'A-Z',
	},
	alphabeticalDescending: {
		id: 'content.page-layout.sort.direction.alphabetical-descending',
		defaultMessage: 'Z-A',
	},
	dateDescending: {
		id: 'content.page-layout.sort.direction.date-descending',
		defaultMessage: 'Newest first',
	},
	dateAscending: {
		id: 'content.page-layout.sort.direction.date-ascending',
		defaultMessage: 'Oldest first',
	},
	numericDescending: {
		id: 'sort-menu.direction.numeric-descending',
		defaultMessage: 'Highest first',
	},
	numericAscending: {
		id: 'sort-menu.direction.numeric-ascending',
		defaultMessage: 'Lowest first',
	},
	directionLabel: {
		id: 'content.page-layout.sort.direction.label',
		defaultMessage: 'Sort direction',
	},
	currentMode: {
		id: 'sort-menu.current-mode',
		defaultMessage: 'Sort: {field}, {direction}',
	},
})

export type SortDirection = 'asc' | 'desc'
export type SortKind = 'alphabetical' | 'date' | 'numeric'

export interface SortField<F extends string = string> {
	readonly value: F
	readonly label: string
	readonly kind: SortKind
}

export interface SortMode<F extends string = string> {
	readonly field: F
	readonly direction: SortDirection
}

const kinds = {
	alphabetical: {
		// The direction a field of this kind starts in, which is also the first choice.
		first: 'asc',
		asc: { label: messages.alphabeticalAscending, icon: ArrowDownAZIcon },
		desc: { label: messages.alphabeticalDescending, icon: ArrowUpZAIcon },
	},
	date: {
		first: 'desc',
		asc: { label: messages.dateAscending, icon: ClockArrowUpIcon },
		desc: { label: messages.dateDescending, icon: ClockArrowDownIcon },
	},
	numeric: {
		first: 'desc',
		asc: { label: messages.numericAscending, icon: ArrowUpNarrowWideIcon },
		desc: { label: messages.numericDescending, icon: ArrowDownWideNarrowIcon },
	},
} as const

/** The mode picking `field` gives: `mode` itself for the field already picked. */
export const sortBy = <F extends string>(
	mode: SortMode<F>,
	{ value, kind }: SortField<F>,
): SortMode<F> => (value === mode.field ? mode : { field: value, direction: kinds[kind].first })

const otherDirection = { asc: 'desc', desc: 'asc' } as const

/**
 * The menu picking a list's order: its fields, then the direction in words that suit the field.
 * `SortMenu(h, { intl, key: 'sort', fields, value: model.sort, onSort: (sort) => ... })`.
 */
export const SortMenu = <M, F extends string>(
	h: Html.H<M>,
	{
		intl,
		key,
		fields,
		value,
		onSort,
		onHover,
	}: {
		readonly intl: VIntlFormatters
		readonly key: string
		readonly fields: ReadonlyArray<SortField<F>>
		readonly value: SortMode<F>
		readonly onSort: (mode: SortMode<F>) => M
		/** The mode a hovered choice would give, for prefetching. */
		readonly onHover?: ((mode: SortMode<F>) => M) | undefined
	},
) => {
	const active = fields.find((field) => field.value === value.field) ?? fields[0]
	const kind = active?.kind ?? 'alphabetical'
	const shown = [...new Set(fields.map((field) => field.kind))]
	const word = (kind: SortKind, direction: SortDirection) =>
		intl.formatMessage(kinds[kind][direction].label)
	const choice = (first: boolean) => {
		const directionOf = (kind: SortKind) =>
			first ? kinds[kind].first : otherDirection[kinds[kind].first]
		return {
			value: directionOf(kind),
			label: word(kind, directionOf(kind)),
			otherLabels: shown
				.filter((other) => other !== kind)
				.map((other) => word(other, directionOf(other))),
		}
	}
	const pick = (send: (mode: SortMode<F>) => M) => (picked: F) => {
		const field = fields.find((each) => each.value === picked)
		return send(field === undefined ? value : sortBy(value, field))
	}
	return SelectMenu(h, {
		key,
		label: intl.formatMessage(messages.currentMode, {
			field: active?.label ?? '',
			direction: word(kind, value.direction),
		}),
		icon: kinds[kind][value.direction].icon,
		options: fields,
		value: active?.value ?? value.field,
		onSelect: pick(onSort),
		onHover: onHover && pick(onHover),
		remainOpen: true,
		toggle: {
			label: intl.formatMessage(messages.directionLabel),
			choices: [choice(true), choice(false)],
			value: value.direction,
			onSelect: (direction) => onSort({ ...value, direction }),
			onHover: onHover && ((direction) => onHover({ ...value, direction })),
		},
	})
}
