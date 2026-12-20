import './ActionMenu.css'

import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import type { View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { Menu } from 'effect/ui/kit'

import type { Icon } from '../../icons/Icon.ts'

export interface ActionMenuOption<M> {
	readonly id: string
	readonly label: string
	readonly icon?: Icon | undefined
	/** Drawn in red, for removing and blocking. */
	readonly danger?: boolean | undefined
	/** Drawn in the brand color, for the main action, such as Play. */
	readonly brand?: boolean | undefined
	/** A link to follow, in place of a message. */
	readonly href?: string | undefined
	/** Marks a link that leaves the App with an external-link icon after the label. */
	readonly external?: boolean | undefined
	readonly onPick?: M | undefined
	/** A separator is drawn above this option. */
	readonly divided?: boolean | undefined
}

/** The parts `view` draws the menu's openers with. */
export interface ActionMenuTriggers {
	/** A button that opens the menu, such as a "more" icon button. */
	readonly button: <B extends View.PartTarget<'button'>>(element: B) => ReturnType<B['attr']>
	/** An area whose right click or long press opens the menu at the pointer. */
	readonly context: <B extends View.PartTarget<'div'>>(element: B) => ReturnType<B['attr']>
}

/**
 * A list of actions in the old button menu's look, on the kit's `Menu`. The caller owns whether it
 * is open: `open` and `onOpenChange`, usually one id in its Model for the one open menu of a list.
 * `view` draws what opens it. Each one under the same parent needs its own `key`.
 */
export const ActionMenu = <M, R = never>(
	h: Html.H<M>,
	{
		key,
		label,
		open,
		options,
		onOpenChange,
		view,
		align = 'end',
	}: {
		readonly key: string
		readonly label: string
		readonly open: boolean
		readonly options: ReadonlyArray<ActionMenuOption<M>>
		readonly onOpenChange: (open: boolean) => M
		readonly view: (triggers: ActionMenuTriggers) => View.Content<M, R>
		/** Which edge lines up with the opener, or with the pointer for a right-click: `end` unless set. */
		readonly align?: 'start' | 'end'
	},
) =>
	Menu(h, {
		key,
		props: {
			open,
			items: options.map(({ id, label }) => ({ value: id, label })),
			side: 'bottom',
			align,
			sideOffset: 8,
			collisionPadding: 8,
		},
		onEmit: {
			RequestedOpen: () => onOpenChange(true),
			RequestedClose: () => onOpenChange(false),
			Picked: ({ value }) => options.find((option) => option.id === value)?.onPick,
			Highlighted: () => undefined,
			RequestedQuery: () => undefined,
			Settled: () => undefined,
		},
		view: (menu) =>
			h.div.class('contents').children(
				view({
					button: (element) => menu.trigger({ element }),
					context: (element) => menu.contextTrigger(element),
				}),
				menu.mounted &&
					menu
						.positioner(h.div.class('z-[9999] m-0 overflow-visible border-0 bg-transparent p-0'))
						.children(
							menu
								.popup(
									h.div.class(
										'floating-expand relative flex flex-col rounded-lg bg-surface-3 p-2 shadow-lg ring-1 ring-surface-5 select-none outline-none [--floating-expand-origin:var(--transform-origin)]',
									),
								)
								.attr('aria-label', label)
								.children(
									menu.arrow(h.div.class('action-menu-arrow')),
									options.flatMap((option) => [
										option.divided === true &&
											h.div
												.key(`${option.id}:divider`)
												.attr('role', 'separator')
												.class('my-1 h-px bg-surface-5'),
										(option.href === undefined
											? menu.item({ element: h.div.key(option.id), value: option.id })
											: menu.linkItem({
													element: h.a.key(option.id).attr('href', option.href),
													value: option.id,
												})
										)
											.class(
												'z-10 flex min-h-10 w-full cursor-pointer items-center no-underline gap-2 rounded-md px-3 py-2 text-base font-semibold leading-5 whitespace-nowrap outline-none data-[highlighted]:bg-surface-4 [&>svg]:size-5 [&>svg]:shrink-0',
												option.danger === true
													? 'text-red [&>svg]:text-red'
													: option.brand === true
														? 'text-brand [&>svg]:text-brand'
														: 'text-contrast [&>svg]:text-primary',
											)
											.children(
												option.icon?.(h).attr('aria-hidden', 'true'),
												option.label,
												option.external === true && ExternalIcon(h).attr('aria-hidden', 'true'),
											),
									]),
								),
						),
			),
	})
