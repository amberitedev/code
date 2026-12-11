import RadioButtonCheckedIcon from '@modrinth/assets/icons/radio-button-checked.svg?view'
import RadioButtonIcon from '@modrinth/assets/icons/radio-button.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

/**
 * A column of radio buttons, one per item, each drawn by `item` as the old scoped slot did. The
 * owner keeps `value` and takes the picked item from `onInput`. The old `forceSelection` picked
 * the first item on setup: an owner that wants it starts its `value` there.
 */
export const RadioButtons = <M, T, R = never>(
	h: Html.H<M>,
	{
		value,
		items,
		onInput,
		item,
	}: {
		readonly value: T
		readonly items: ReadonlyArray<T>
		readonly onInput?: ((value: T) => M) | undefined
		readonly item?: ((item: T) => View.Content<M, R> | string) | undefined
	},
) =>
	h.div.class('flex flex-col gap-1').children(
		...items.map((entry, index) => {
			const selected = value === entry
			const button = h.button
				.key(`radio-button-${index}`)
				.class(
					'p-0 py-2 px-2 w-fit border-0 font-medium flex gap-2 transition-all items-center cursor-pointer active:scale-95 hover:bg-button-bg rounded-xl',
					selected ? 'text-contrast bg-button-bg' : 'text-primary bg-transparent',
				)
				.children(
					selected
						? RadioButtonCheckedIcon(h).class('text-brand h-5 w-5')
						: RadioButtonIcon(h).class('h-5 w-5'),
					item?.(entry),
				)
			return onInput ? button.on('click', onInput(entry)) : button
		}),
	)
