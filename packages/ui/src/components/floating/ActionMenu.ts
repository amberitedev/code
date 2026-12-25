import './ActionMenu.css'

import CheckIcon from '@modrinth/assets/icons/check.svg?view'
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
	'floating-expand relative rounded-[14px] bg-surface-3 shadow-lg ring-1 ring-surface-5 select-none outline-none [--floating-expand-origin:var(--transform-origin)]'
/** The rows' box inside the popup, beside its arrow. It scrolls when they do not fit the window. */
export const menuScrollClass =
	'flex max-h-(--available-height) flex-col overflow-x-hidden overflow-y-auto p-2'
export const menuItemClass =
	'z-10 flex min-h-10 w-full cursor-pointer items-center no-underline gap-2 rounded-[10px] px-3 py-2 text-base font-semibold leading-5 whitespace-nowrap outline-none hover:bg-surface-4 data-[highlighted]:bg-surface-4 [&>svg]:size-5 [&>svg]:shrink-0 [&[aria-disabled=true]]:cursor-not-allowed [&[aria-disabled=true]]:opacity-50'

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

/** The keyboard's way to a row's trailing button: Right moves to it, and Left moves back. */
export const TrailingKeys = Mount.make('ActionMenuTrailingKeys', {}, (row: HTMLElement) =>
	Effect.suspend(() => {
		const onKeydown = (event: KeyboardEvent) => {
			const button = row.querySelector<HTMLElement>('.button-menu-trailing')
			const inside = event.target === button
			if (inside ? event.key === 'ArrowLeft' : event.key === 'ArrowRight') {
				event.preventDefault()
				event.stopPropagation()
				;(inside ? row.querySelector<HTMLElement>('[role="menuitem"]') : button)?.focus()
			} else if (inside && (event.key === 'Enter' || event.key === ' ')) event.stopPropagation()
		}
		row.addEventListener('keydown', onKeydown)
		return Effect.never.pipe(
			Effect.ensuring(Effect.sync(() => row.removeEventListener('keydown', onKeydown))),
		)
	}),
)

export interface ActionMenuOption<M> {
	readonly id: string
	readonly label: string
	readonly icon?: Icon | undefined
	/** Drawn before the label in place of an icon, such as an avatar. */
	readonly leading?: View.Content<M> | undefined
	/** Whether this is the picked one of a set, which gets a check. */
	readonly selected?: boolean | undefined
	/** A second action at the end of the row, shown while the row is hovered. It keeps the menu open. */
	readonly trailing?:
		| { readonly label: string; readonly icon: Icon; readonly onPick: M }
		| undefined
	/** Drawn in red, for removing and blocking. */
	readonly danger?: boolean | undefined
	/** With `danger`: red only while hovered, as a filled row. */
	readonly fillsOnHover?: boolean | undefined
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
	readonly button: <B extends View.PartTarget<'button'>>(
		element: B,
		disabled?: boolean,
	) => ReturnType<B['attr']>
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
		side = 'bottom',
		atPointer = false,
		align = atPointer ? 'start' : 'end',
		sideOffset = atPointer ? 0 : 8,
		...menu
	}: {
		readonly key: string
		readonly label: string
		readonly open: boolean
		readonly options: ReadonlyArray<ActionMenuOption<M>>
		readonly onOpenChange: (open: boolean) => M
		readonly view: (triggers: ActionMenuTriggers) => View.Content<M, R>
		/** Whether a right click opened it: it then starts at the pointer, without an arrow. */
		readonly atPointer?: boolean
		/** Which edge lines up with the opener, or with the pointer for a right-click: `end` unless set. */
		readonly align?: 'start' | 'end'
		/** Where the menu opens: `bottom` unless set. */
		readonly side?: 'bottom' | 'right'
		/** The gap to the opener in pixels. */
		readonly sideOffset?: number
	},
) =>
	optionsMenu(h, {
		...menu,
		position: { side, align, sideOffset },
		arrow: !atPointer,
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
		arrow = false,
		opener,
	}: {
		readonly key: string
		readonly label: string
		readonly open: boolean
		readonly options: ReadonlyArray<ActionMenuOption<M>>
		readonly onOpenChange: (open: boolean) => M
		readonly position:
			| {
					readonly side: 'bottom' | 'right'
					readonly align: 'start' | 'end'
					readonly sideOffset: number
			  }
			| {
					readonly parentItem: string
					readonly sideOffset: number
					readonly alignOffset: number
			  }
		readonly arrow?: boolean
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
					option.leading ?? option.icon?.(h).attr('aria-hidden', 'true'),
					option.label,
					option.external === true && ExternalIcon(h).attr('aria-hidden', 'true'),
					option.selected !== undefined &&
						option.trailing === undefined &&
						h.span
							.class(
								'ml-auto box-content flex size-5 shrink-0 items-center justify-center pl-2 text-brand',
							)
							.children(
								option.selected && CheckIcon(h).class('size-5').attr('aria-hidden', 'true'),
							),
				]
				if (submenu !== undefined)
					return optionsMenu<M, never>(h, {
						key: `submenu:${option.id}`,
						label: option.label,
						...submenu,
						position: { parentItem: option.id, sideOffset: 2, alignOffset: -8 },
						opener: ({ item }) =>
							menu
								.item({ element: item(h.div), value: option.id })
								.class(menuItemClass, 'data-[popup-open]:bg-surface-4', toneClass(option))
								.children(
									...children,
									ChevronRightIcon(h).class('ml-auto !text-secondary').attr('aria-hidden', 'true'),
								),
					})
				if (option.href === undefined && option.tooltip === undefined) {
					const item = menu
						.item({ element: h.div.key(option.id), value: option.id })
						.attr('aria-current', option.selected === true ? 'true' : undefined)
						.class(menuItemClass, toneClass(option))
						.children(children)
					return option.trailing === undefined
						? item
						: withTrailing(h, option, option.trailing, item)
				}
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
					button: (element, disabled = false) => menu.trigger({ element, disabled }),
					context: (element) => menu.contextTrigger(element),
					item: (element) => menu.submenuTrigger(element),
				}),
				menu.mounted &&
					menu.positioner(h.div.class(menuPositionerClass)).children(
						menu
							.popup(
								h.div.class(
									menuPopupClass,
									nested && '[--floating-expand-x:0.3] [--floating-expand-y:0.8]',
								),
							)
							.attr('aria-label', label)
							.children(
								arrow && menu.arrow(h.div.class('action-menu-arrow')),
								h.div
									.class(menuScrollClass)
									.children(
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
					),
			)
		},
	})

/** A row with its trailing action, whose place holds the selected row's check until it is hovered. */
const withTrailing = <M>(
	h: Html.H<M>,
	option: ActionMenuOption<M>,
	trailing: NonNullable<ActionMenuOption<M>['trailing']>,
	item: View.Content<M>,
) =>
	h.div
		.key(`${option.id}:row`)
		.class('group/button-menu-item relative flex items-center')
		.onMount(TrailingKeys({}))
		.children(
			h.div.class('min-w-0 flex-1').children(item),
			Tooltip(h, {
				key: `${option.id}:trailing`,
				text: trailing.label,
				trigger: h.button
					.attrs({
						type: 'button',
						tabindex: '-1',
						'aria-label': `${trailing.label} ${option.label}`,
					})
					.style({ '--button-menu-trailing-color': 'var(--color-red)' })
					.class(
						"button-menu-trailing relative flex size-10 shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0 opacity-0 pointer-events-none before:pointer-events-none before:absolute before:size-8 before:rounded-full before:content-[''] focus-visible:outline-none group-hover/button-menu-item:pointer-events-auto group-hover/button-menu-item:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 [&>svg]:relative [&>svg]:z-[1] [&>svg]:size-5",
					)
					.on('click', trailing.onPick)
					.children(trailing.icon(h).attr('aria-hidden', 'true')),
			}),
			option.selected === true &&
				h.span
					.attr('aria-hidden', 'true')
					.class(
						'pointer-events-none absolute right-0 flex size-10 items-center justify-center text-brand group-hover/button-menu-item:opacity-0 group-has-[.button-menu-trailing:focus-visible]/button-menu-item:opacity-0',
					)
					.children(CheckIcon(h).class('size-5')),
		)

const toneClass = (option: ActionMenuOption<unknown>) =>
	option.danger === true && option.fillsOnHover === true
		? 'text-contrast [&>svg]:text-primary hover:!bg-red hover:text-[var(--color-accent-contrast)] hover:[&>svg]:text-inherit data-[highlighted]:!bg-red data-[highlighted]:text-[var(--color-accent-contrast)] data-[highlighted]:[&>svg]:text-inherit'
		: option.danger === true
			? 'text-red [&>svg]:text-red'
			: option.warning === true
				? 'text-orange [&>svg]:text-orange'
				: option.brand === true
					? 'text-brand [&>svg]:text-brand'
					: option.selected === false
						? 'text-primary hover:text-contrast data-[highlighted]:text-contrast [&>svg]:text-primary'
						: 'text-contrast [&>svg]:text-primary'
