import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'

/**
 * A card of the library, whatever it shows: a square picture over a name and a line about it, or
 * beside them when `compact`. `press` is what the whole card does, and `action` sits on the
 * picture. With `select` it can be picked by the circle in its corner, by a shift-click, and once
 * something is picked by a click anywhere on it.
 */
export const LibraryCard = <M, R = never>(
	h: Html.H<M>,
	card: {
		readonly key: string
		readonly name: string
		readonly about: string
		readonly compact: boolean
		readonly picture: View.Content<M, R>
		readonly press?:
			| { readonly label: string; readonly href: string }
			| { readonly label: string; readonly onClick: M | undefined }
			| undefined
		readonly action?: View.Content<M, R> | undefined
		/** Where `action` sits on a card that is not compact. */
		readonly actionClass?: string
		readonly select?:
			| {
					readonly selected: boolean
					/** Something is picked, so a click on the card picks too. */
					readonly selecting: boolean
					/** Names the circle, and the whole card while `selecting`. */
					readonly label: string
					readonly cardLabel: string
					readonly onToggle: (range: boolean) => M
					/** Shift is held, and a click with it picks from this card on. */
					readonly rangeStart: boolean
			  }
			| undefined
		/** Dimmed and dead, such as while other cards are being picked. */
		readonly inert?: boolean
	},
) => {
	const { press, select } = card
	const selected = select?.selected === true
	const overlayClass = 'absolute inset-0 z-[1] rounded-xl -outline-offset-2'
	const button = () =>
		h.button
			.attr('type', 'button')
			.class(overlayClass, 'cursor-pointer border-0 bg-transparent p-0')
	/** A click on the card. A message keeps a link from being followed. */
	const onClick = ({ shift }: { readonly shift: boolean }): M | undefined =>
		select !== undefined && (select.selecting || shift)
			? select.onToggle(shift)
			: press !== undefined && 'onClick' in press
				? press.onClick
				: undefined
	const overlay = () => {
		if (card.inert === true) return undefined
		if (select?.selecting === true)
			return button()
				.key('select')
				.attrs({ 'aria-label': select.cardLabel, 'aria-pressed': selected ? 'true' : 'false' })
				.on('click', onClick)
		if (press === undefined) return undefined
		if ('href' in press)
			return h.a
				.key('open')
				.attrs({ href: press.href, 'aria-label': press.label, draggable: 'false' })
				.class(overlayClass)
				.on('click', onClick, { preventDefault: true })
		return button().key('press').attr('aria-label', press.label).on('click', onClick)
	}
	/** A line of text that shows whole on hover when it is cut off, and presses like the card. */
	const line = (name: string, text: string, className: string) => {
		const link = h.a.class('relative z-[2] block truncate text-inherit no-underline')
		const live = card.inert !== true && (press !== undefined || select?.selecting === true)
		return h.p.class('m-0 w-full', className).children(
			Tooltip(h, {
				key: `${name}:${card.key}:${text}`,
				text,
				truncated: true,
				// It lies over the card's own link, which would take the hover.
				trigger: (live
					? link
							.class('cursor-pointer')
							.attrs({
								href:
									select?.selecting !== true && press !== undefined && 'href' in press
										? press.href
										: undefined,
								tabindex: '-1',
								draggable: 'false',
							})
							.on('click', onClick, { preventDefault: true })
					: link
				).children(text),
			}),
		)
	}
	return h.div
		.key(card.key)
		.class(
			'group/card card-shadow relative flex w-full min-w-0 select-none overflow-clip border border-solid bg-surface-3 text-left transition-[border-color,filter]',
			selected
				? '[border-color:color-mix(in_srgb,var(--color-text-primary)_40%,transparent)] brightness-110'
				: 'border-divider',
			card.inert === true
				? 'cursor-default opacity-50'
				: (press !== undefined || select?.selecting === true) && 'hover:brightness-110',
			card.compact
				? 'flex-row items-center gap-2.5 rounded-xl p-2.5'
				: 'flex-col items-start justify-end gap-3 rounded-[20px] p-3',
		)
		.children(
			overlay(),
			h.div
				.class(
					'relative flex max-w-full shrink-0 items-center overflow-clip',
					card.compact ? 'size-10 rounded-lg' : 'aspect-square min-w-full rounded-2xl',
				)
				.children(
					card.picture,
					card.action !== undefined &&
						h.div
							.class(
								'absolute z-[2] flex items-center justify-center',
								card.compact ? 'inset-0' : (card.actionClass ?? 'bottom-2.5 right-2.5'),
							)
							.children(card.action),
				),
			h.div
				.class(
					'flex w-full min-w-0 flex-col items-start justify-center gap-1 px-0.5',
					card.compact && 'pr-10',
				)
				.children(
					line('name', card.name, 'text-base font-semibold leading-5 text-contrast'),
					line('about', card.about, 'text-sm font-medium leading-[18px] text-primary'),
				),
			select !== undefined &&
				Tooltip(h, {
					key: `pick:${card.key}`,
					text: select.label,
					trigger: h.button
						.attrs({
							type: 'button',
							'data-pick': '',
							tabindex: '-1',
							'aria-label': select.label,
							'aria-pressed': selected ? 'true' : 'false',
						})
						.class(
							'group/selection absolute z-[2] flex size-[50px] cursor-pointer items-start justify-center border-0 bg-transparent p-0 pt-4',
							card.compact ? '-right-1 -top-1' : 'right-2 top-1.5',
						)
						.on('click', ({ shift }) => select.onToggle(shift))
						.children(
							h.span
								.class(
									'relative flex items-center justify-center rounded-full transition-opacity duration-200 ease-out group-hover/selection:brightness-125',
									card.compact ? 'size-[20px]' : 'size-[24px]',
									selected
										? 'bg-contrast text-surface-4'
										: 'border-2 border-solid border-primary bg-transparent opacity-0 group-hover/card:opacity-100 group-has-[:focus-visible]/card:opacity-100',
									select.rangeStart && 'outline-offset-1 [outline:3px_solid_var(--color-purple)]',
								)
								.children(
									selected &&
										CheckIcon(h).attr('aria-hidden', 'true').class('size-4 [stroke-width:3]'),
								),
						),
				}),
		)
}
