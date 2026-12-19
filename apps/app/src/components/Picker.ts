import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import type { Html } from 'effect/ui/html'

type Icon = typeof CheckIcon

/**
 * A button showing the picked option, opening a menu of the others: the old `Combobox` with a
 * fixed list. `onPick` gives the message for an option.
 */
export const Picker = <M, K extends string>(
	h: Html.H<M>,
	{
		key,
		icon,
		label,
		value,
		options,
		onPick,
		class: className,
	}: {
		readonly key: string
		readonly icon?: Icon | undefined
		/** Names the button for a screen reader. */
		readonly label: string
		readonly value: K
		readonly options: ReadonlyArray<readonly [K, string]>
		readonly onPick: (value: K) => M
		readonly class?: string | undefined
	},
) =>
	FloatingMenu(h, {
		key,
		props: {
			label,
			align: 'start',
			closeOnClick: true,
			class: [
				'btn-wrapper flex h-9 cursor-pointer items-center gap-2 rounded-xl border-none bg-button-bg px-2.5 text-base font-medium text-primary hover:brightness-110',
				className,
			]
				.filter(Boolean)
				.join(' '),
		},
		slots: {
			default: [
				icon?.(h).class('size-5 shrink-0 text-primary').attr('aria-hidden', 'true'),
				h.span
					.class('min-w-0 flex-1 truncate text-left text-contrast')
					.children(options.find(([option]) => option === value)?.[1]),
				DropdownIcon(h).class('-ml-0.5 size-5 shrink-0 text-contrast'),
			],
			popper: h.div
				.attr('role', 'menu')
				.class('flex max-h-80 min-w-40 flex-col overflow-y-auto p-1')
				.children(
					options.map(([option, optionLabel]) =>
						h.button
							.key(option)
							.attrs({
								type: 'button',
								role: 'menuitemradio',
								'aria-checked': option === value ? 'true' : 'false',
							})
							.class(
								'flex w-full cursor-pointer items-center justify-between gap-4 rounded-lg border-none bg-transparent px-3 py-2 text-left text-primary hover:bg-button-bg hover:text-contrast',
								option === value && 'text-contrast',
							)
							.on('click', onPick(option))
							.children(
								optionLabel,
								option === value ? CheckIcon(h).class('size-4') : h.span.class('size-4'),
							),
					),
				),
		},
	})
