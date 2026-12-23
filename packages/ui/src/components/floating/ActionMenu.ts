import './ActionMenu.css'

import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import ExternalIcon from '@modrinth/assets/icons/external.svg?view'
import * as Effect from 'effect/Effect'
import { Component, Mount, type View } from 'effect/ui'
import type { Html } from 'effect/ui/html'
import { Menu } from 'effect/ui/kit'

import type { Icon } from '../../icons/Icon.ts'
import { Tooltip } from './Tooltip.ts'

// The look every menu shares, for one drawn on the kit's `Menu` elsewhere, such as `SelectMenu`.
export const menuPositionerClass = 'z-[9999] m-0 overflow-visible border-0 bg-transparent p-0'
export const menuPopupClass =
	'floating-expand relative flex flex-col rounded-lg bg-surface-3 p-2 shadow-lg ring-1 ring-surface-5 select-none outline-none [--floating-expand-origin:var(--transform-origin)]'
export const menuItemClass =
	'z-10 flex min-h-10 w-full cursor-pointer items-center no-underline gap-2 rounded-md px-3 py-2 text-base font-semibold leading-5 whitespace-nowrap outline-none hover:bg-surface-4 data-[highlighted]:bg-surface-4 [&>svg]:size-5 [&>svg]:shrink-0 [&[aria-disabled=true]]:cursor-not-allowed [&[aria-disabled=true]]:opacity-50'

/**
 * Mounted on a list: Shift+Enter in an element with `data-shift-enter-menu` opens the menu that
 * element has with `context`, as the context menu key does. A link would open a window instead.
 */
export const OpenMenusOnShiftEnter = Mount.make('OpenMenusOnShiftEnter', {}, (list: HTMLElement) =>
	Effect.acquireUseRelease(
		Effect.sync(() => {
			const open = (event: KeyboardEvent) => {
				if (event.key !== 'Enter' || !event.shiftKey || !(event.target instanceof Element)) return
				const owner = event.target.closest('[data-shift-enter-menu]')
				if (owner === null) return
				event.preventDefault()
				event.stopPropagation()
				owner.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }))
			}
			list.addEventListener('keydown', open)
			return () => list.removeEventListener('keydown', open)
		}),
		() => Effect.never,
		(stop) => Effect.sync(stop),
	).pipe(Effect.as(Component.noop)),
)

export interface ActionMenuOption<M> {
	readonly id: string
	readonly label: string
	readonly icon?: Icon | undefined
	/** Drawn in red, for removing and blocking. */
	readonly danger?: boolean | undefined
	/** Drawn in orange, for giving something up that can be had again. */
	readonly warning?: boolean | undefined
	/** Drawn in the brand color, for the main action, such as Play. */
	readonly brand?: boolean | undefined
	/** A link to follow, in place of a message. */
	readonly href?: string | undefined
	/** Marks a link that leaves the App with an external-link icon after the label. */
	readonly external?: boolean | undefined
	readonly onPick?: M | undefined
	/** A separator is drawn above this option. */
	readonly divided?: boolean | undefined
	/** Shown dimmed, and ignores the pointer and keys. */
	readonly disabled?: boolean | undefined
	/** Shown on hover, such as why the option is disabled. */
	readonly tooltip?: string | undefined
	/** Opens these options in a menu beside this one, in place of a message or link. */
	readonly submenu?:
		| {
				readonly open: boolean
				readonly onOpenChange: (open: boolean) => M
				readonly options: ReadonlyArray<ActionMenuOption<M>>
		  }
		| undefined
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
		view,
		align = 'end',
		...menu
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
	optionsMenu(h, {
		...menu,
		position: { side: 'bottom', align, sideOffset: 8 },
		opener: view,
	})

type Openers = ActionMenuTriggers & {
	/** The parent menu's option that opens this one. */
	readonly item: <B extends View.PartTarget<'div'>>(element: B) => ReturnType<B['attr']>
}

/** The menu itself, and each submenu in it. */
const optionsMenu = <M, R>(
	h: Html.H<M>,
	{
		key,
		label,
		open,
		options,
		onOpenChange,
		position,
		opener,
	}: {
		readonly key: string
		readonly label: string
		readonly open: boolean
		readonly options: ReadonlyArray<ActionMenuOption<M>>
		readonly onOpenChange: (open: boolean) => M
		readonly position:
			| { readonly side: 'bottom'; readonly align: 'start' | 'end'; readonly sideOffset: number }
			| {
					readonly parentItem: string
					readonly sideOffset: number
					readonly alignOffset: number
			  }
		readonly opener: (parts: Openers) => View.Content<M, R>
	},
): View.Content<M, R> =>
	Menu(h, {
		key,
		props: {
			open,
			items: options.map(({ id, label, disabled }) => ({ value: id, label, disabled })),
			collisionPadding: 8,
			...position,
		},
		onEmit: {
			RequestedOpen: () => onOpenChange(true),
			RequestedClose: () => onOpenChange(false),
			Picked: ({ value }) => options.find((option) => option.id === value)?.onPick,
			Highlighted: () => undefined,
			RequestedQuery: () => undefined,
			Settled: () => undefined,
		},
		view: (menu) => {
			// A tooltip needs a link or button to hang on, so an option with one is a link item.
			const itemOf = (option: ActionMenuOption<M>): View.Content<M> => {
				const { submenu } = option
				const children = [
					option.icon?.(h).attr('aria-hidden', 'true'),
					option.label,
					option.external === true && ExternalIcon(h).attr('aria-hidden', 'true'),
				]
				if (submenu !== undefined)
					return optionsMenu<M, never>(h, {
						key: `submenu:${option.id}`,
						label: option.label,
						...submenu,
						position: { parentItem: option.id, sideOffset: 10, alignOffset: -8 },
						opener: ({ item }) =>
							menu
								.item({ element: item(h.div), value: option.id })
								.class(menuItemClass, 'data-[popup-open]:bg-surface-4', toneClass(option))
								.children(
									...children,
									ChevronRightIcon(h).class('ml-auto !text-secondary').attr('aria-hidden', 'true'),
								),
					})
				if (option.href === undefined && option.tooltip === undefined)
					return menu
						.item({ element: h.div.key(option.id), value: option.id })
						.class(menuItemClass, toneClass(option))
						.children(children)
				const link = menu
					.linkItem({
						element: h.a
							.key(option.id)
							.attrs({ href: option.disabled === true ? undefined : option.href }),
						value: option.id,
					})
					.class(menuItemClass, toneClass(option))
					.children(children)
				return option.tooltip === undefined
					? link
					: Tooltip(h, { key: `${option.id}:tooltip`, text: option.tooltip, trigger: link })
			}
			const nested = 'parentItem' in position
			return h.div.class('contents').children(
				opener({
					button: (element) => menu.trigger({ element }),
					context: (element) => menu.contextTrigger(element),
					item: (element) => menu.submenuTrigger(element),
				}),
				menu.mounted &&
					menu.positioner(h.div.class(menuPositionerClass)).children(
						menu
							.popup(
								h.div.class(
									menuPopupClass,
									nested && 'max-h-[min(24rem,var(--available-height))] overflow-y-auto',
								),
							)
							.attr('aria-label', label)
							.children(
								!nested && menu.arrow(h.div.class('action-menu-arrow')),
								options.flatMap((option) => [
									option.divided === true &&
										h.div
											.key(`${option.id}:divider`)
											.attr('role', 'separator')
											.class('my-1 h-px shrink-0 bg-surface-5'),
									itemOf(option),
								]),
							),
					),
			)
		},
	})

const toneClass = (option: ActionMenuOption<unknown>) =>
	option.danger === true
		? 'text-red [&>svg]:text-red'
		: option.warning === true
			? 'text-orange [&>svg]:text-orange'
			: option.brand === true
				? 'text-brand [&>svg]:text-brand'
				: 'text-contrast [&>svg]:text-primary'
