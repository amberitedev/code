import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import type { Html } from 'effect/ui/html'

import { FloatingMenu } from '../floating/FloatingMenu.ts'

/**
 * A button that opens a list of choices: `Combobox(h, { prefix: 'Sort by:', options, value, onSelect })`.
 * `width` is a Tailwind width class for the button.
 */
export const Combobox = <M, V extends string | number>(
	h: Html.H<M>,
	{
		key,
		prefix,
		options,
		value,
		onSelect,
		width,
	}: {
		readonly key: string
		readonly prefix: string
		readonly options: ReadonlyArray<{ readonly value: V; readonly label: string }>
		readonly value: V
		readonly onSelect: (value: V) => M
		readonly width: string
	},
) =>
	FloatingMenu(h, {
		key,
		props: {
			align: 'start',
			closeOnClick: true,
			class: `${width} button-frame--base relative inline-flex h-9 min-w-0 cursor-pointer items-center justify-between gap-2 overflow-hidden rounded-xl border-0 bg-button-bg px-2.5 text-left text-base font-medium text-contrast transition-[filter] duration-150 hover:brightness-(--hover-brightness) active:translate-y-px`,
		},
		slots: {
			default: [
				h.span
					.class('flex min-w-0 items-center gap-1.5')
					.children(
						h.span.class('font-semibold text-primary').children(prefix),
						h.span
							.class('min-w-0 truncate font-medium leading-tight')
							.children(options.find((option) => option.value === value)?.label ?? ''),
					),
				ChevronLeftIcon(h).class('size-5 shrink-0 -rotate-90'),
			],
			popper: h.div.class('flex flex-col gap-0.5 p-1').children(
				options.map((option) =>
					h.button
						.key(String(option.value))
						.attr('type', 'button')
						.attr('role', 'option')
						.attr('aria-selected', option.value === value ? 'true' : 'false')
						.class(
							'flex w-full cursor-pointer items-center rounded-md border-0 px-3 py-2 text-left font-medium text-contrast hover:bg-button-bg',
							option.value === value ? 'bg-button-bg' : 'bg-transparent',
						)
						.on('click', onSelect(option.value))
						.children(option.label),
				),
			),
		},
	})
