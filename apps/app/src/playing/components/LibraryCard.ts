import { FloatingMenu } from '@amberite/ui/components/floating/FloatingMenu'
import type { Icon } from '@amberite/ui/icons/Icon'
import MoreVerticalIcon from '@modrinth/assets/icons/more-vertical.svg?view'
import type { View } from 'effect/ui'
import { Html } from 'effect/ui/html'

/**
 * A card of the library, whatever it shows: a square picture over a name and a line about it, or
 * beside them when `compact`. With `link` the whole card opens it; `action` sits on the picture.
 */
export const LibraryCard = <M, R = never>(
	h: Html.H<M>,
	card: {
		readonly key: string
		readonly name: string
		readonly about: string
		readonly compact: boolean
		readonly picture: View.Content<M, R>
		readonly link?: { readonly href: string; readonly label: string }
		readonly action?: View.Content<M, R> | undefined
		readonly menu?: {
			readonly label: string
			readonly items: ReadonlyArray<{
				readonly icon: Icon
				readonly label: string
				readonly danger?: boolean
				readonly onClick: M
			}>
		}
	},
) =>
	h.div
		.key(card.key)
		.class(
			'group/card card-shadow relative flex w-full min-w-0 select-none overflow-clip border border-solid border-divider bg-surface-3 text-left',
			card.link !== undefined && 'transition-[filter] hover:brightness-110',
			card.compact
				? 'flex-row items-center gap-2.5 rounded-xl p-2.5'
				: 'flex-col items-start justify-end gap-3 rounded-xl p-3',
		)
		.children(
			card.link !== undefined &&
				h.a
					.attrs({ href: card.link.href, 'aria-label': card.link.label })
					.class('absolute inset-0 z-[1] rounded-xl -outline-offset-2'),
			card.menu !== undefined &&
				h.div
					.class(
						'absolute right-1.5 top-1.5 z-[2] opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100',
					)
					.children(
						FloatingMenu(h, {
							key: `more:${card.key}`,
							props: {
								label: card.menu.label,
								align: 'end',
								closeOnClick: true,
								class:
									'flex size-8 cursor-pointer items-center justify-center rounded-full border-none bg-surface-4 text-primary hover:text-contrast',
							},
							slots: {
								default: MoreVerticalIcon(h).class('size-5'),
								popper: h.div
									.attr('role', 'menu')
									.class('flex min-w-44 flex-col p-1')
									.children(
										card.menu.items.map(({ icon, label, danger, onClick }) =>
											h.button
												.key(label)
												.attrs({ type: 'button', role: 'menuitem' })
												.class(
													'flex w-full cursor-pointer items-center gap-2 rounded-lg border-none bg-transparent px-3 py-2 text-left',
													danger
														? 'text-red hover:bg-highlight-red'
														: 'text-primary hover:bg-surface-5 hover:text-contrast',
												)
												.on('click', onClick)
												.children(icon(h).class('size-5'), label),
										),
									),
							},
						}),
					),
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
								card.compact ? 'inset-0' : 'bottom-1.5 right-1.5 size-12',
							)
							.children(card.action),
				),
			h.div
				.class('flex w-full min-w-0 flex-col items-start justify-center gap-1 px-0.5')
				.children(
					h.p
						.class('m-0 w-full truncate text-base font-semibold leading-5 text-contrast')
						.attr('title', card.name)
						.children(card.name),
					h.p
						.class('m-0 w-full truncate text-sm font-medium leading-[18px] text-primary')
						.attr('title', card.about)
						.children(card.about),
				),
		)
