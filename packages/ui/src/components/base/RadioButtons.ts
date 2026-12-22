import RadioButtonCheckedIcon from '@modrinth/assets/icons/radio-button-checked.svg?view'
import RadioButtonIcon from '@modrinth/assets/icons/radio-button.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { RadioGroup } from 'effect/ui/kit'

/**
 * A column of radio buttons on the kit's `RadioGroup`, one per value in `items`, each drawn by
 * `item`. The owner keeps `value` and stores what `onInput` picks. The old `forceSelection` picked
 * the first item on setup: an owner that wants it starts its `value` there.
 */
export const RadioButtons = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		value,
		items,
		label,
		row = false,
		onInput,
		item,
	}: {
		readonly key?: string | undefined
		readonly value: string | null
		readonly items: ReadonlyArray<string>
		/** The group's accessible name. */
		readonly label?: string | undefined
		/** Lays the buttons out in a wrapping row instead of a column. */
		readonly row?: boolean
		readonly onInput?: ((value: string) => M) | undefined
		readonly item?: ((value: string) => View.Content<M, R> | string) | undefined
	},
) =>
	RadioGroup(h, {
		...(key === undefined ? {} : { key }),
		props: { value, items: items.map((value) => ({ value })) },
		onEmit: { Picked: ({ value }) => onInput?.(value) },
		view: (radioGroup) =>
			radioGroup
				.root(
					h.div
						.class('flex gap-1', row ? 'flex-row flex-wrap' : 'flex-col')
						.attr('aria-label', label),
				)
				.children(
					items.map((entry) => {
						const selected = value === entry
						return radioGroup
							.radio({
								element: h.button
									.key(entry)
									.class(
										'flex w-fit cursor-pointer items-center gap-2 rounded-xl border-0 p-0 px-2 py-2 font-medium transition-all hover:bg-button-bg active:scale-95',
										selected ? 'bg-button-bg text-contrast' : 'bg-transparent text-primary',
									),
								value: entry,
							})
							.children(
								selected
									? RadioButtonCheckedIcon(h).class('h-5 w-5 text-brand')
									: RadioButtonIcon(h).class('h-5 w-5'),
								item?.(entry),
							)
					}),
				),
	})
