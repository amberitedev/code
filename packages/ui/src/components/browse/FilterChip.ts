import BanIcon from '@modrinth/assets/icons/ban.svg?view'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import type { Html } from 'effect/ui/html'

import { defineMessages, type VIntlFormatters } from '../../composables/i18n.ts'
import type { Icon } from '../../icons/Icon.ts'

const messages = defineMessages({
	exclude: { id: 'browse.filters.exclude', defaultMessage: 'Exclude {option}' },
})

export type FilterChipState = 'off' | 'included' | 'excluded'

/** A filter's size and shape, for a chip that isn't a `FilterChip`. */
export const filterChipClass =
	'inline-flex h-7 max-w-full items-center gap-1.5 whitespace-nowrap rounded-lg border border-solid px-2 text-sm font-medium'

export const filterChipTone = {
	off: 'border-surface-5 bg-transparent text-primary',
	included: 'border-transparent bg-button-bgSelected text-button-textSelected',
	excluded: 'border-transparent bg-highlight-red text-contrast',
}

export const filterChipHover = {
	off: 'hover:bg-surface-4 hover:text-contrast',
	included: 'hover:brightness-(--hover-brightness)',
	excluded: 'hover:brightness-(--hover-brightness)',
}

/** A quiet text button beside chips, such as "More" and "Unlock". */
export const filterTextButtonClass =
	'inline-flex h-7 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-lg border-none bg-transparent px-2 text-sm font-medium text-secondary transition-colors hover:bg-surface-4 hover:text-contrast'

/**
 * A filter to switch on: `FilterChip(h, { key, intl, label: 'Fabric', state, onToggle })`. With
 * `onExclude` it gets a second button that filters the option out instead.
 */
export const FilterChip = <M>(
	h: Html.H<M>,
	{
		key,
		intl,
		label,
		state,
		icon,
		iconColor,
		iconClass,
		onToggle,
		onExclude,
	}: {
		readonly key: string
		readonly intl: VIntlFormatters
		readonly label: string
		readonly state: FilterChipState
		readonly icon?: Icon | undefined
		readonly iconColor?: string | undefined
		readonly iconClass?: string | undefined
		readonly onToggle: M
		readonly onExclude?: M | undefined
	},
) => {
	const idleIcon = icon?.(h)
		.class('size-4 shrink-0', iconColor === undefined && 'text-secondary', iconClass)
		.style({ color: iconColor })
		.attr('aria-hidden', 'true')
	const text = h.span.class('truncate', state === 'excluded' && 'line-through').children(label)
	if (onExclude === undefined) {
		const mark = state === 'included' ? CheckIcon : state === 'excluded' ? BanIcon : undefined
		return h.button
			.key(key)
			.attrs({ type: 'button', 'aria-pressed': state === 'included' ? 'true' : 'false' })
			.class(
				filterChipClass,
				'cursor-pointer transition-colors duration-150',
				filterChipTone[state],
				state === 'off' && filterChipHover.off,
			)
			.on('click', onToggle)
			.children(
				mark
					? mark(h)
							.class('size-4 shrink-0')
							.attrs({
								'aria-hidden': 'true',
								'stroke-width': mark === CheckIcon ? '3' : undefined,
							})
					: idleIcon,
				text,
			)
	}
	return h.span
		.key(key)
		.class(
			'inline-flex h-7 max-w-full items-stretch overflow-hidden rounded-lg border border-solid text-sm font-medium transition-colors duration-150',
			filterChipTone[state],
		)
		.children(
			h.button
				.attrs({ type: 'button', 'aria-pressed': state === 'included' ? 'true' : 'false' })
				.class(
					'flex min-w-0 cursor-pointer items-center gap-1.5 border-none bg-transparent px-2 text-inherit transition-[background-color] duration-150',
					filterChipHover[state],
				)
				.on('click', onToggle)
				.children(idleIcon, text),
			h.button
				.attrs({
					type: 'button',
					'aria-label': intl.formatMessage(messages.exclude, { option: label }),
					'aria-pressed': state === 'excluded' ? 'true' : 'false',
				})
				.class(
					'grid w-7 shrink-0 cursor-pointer place-items-center border-0 border-l border-solid border-inherit bg-transparent p-0 transition-[background-color,color] duration-150',
					state === 'off'
						? 'text-secondary hover:bg-surface-4 hover:text-contrast'
						: `text-inherit ${filterChipHover[state]}`,
				)
				.on('click', onExclude)
				.children(BanIcon(h).class('size-4').attr('aria-hidden', 'true')),
		)
}
