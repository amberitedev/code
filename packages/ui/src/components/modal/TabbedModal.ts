import './TabbedModal.css'

import ChevronLeftIcon from '@modrinth/assets/icons/chevron-left.svg?view'
import ArrowUpRightIcon from '@modrinth/assets/icons/arrow-up-right.svg?view'
import ChevronRightIcon from '@modrinth/assets/icons/chevron-right.svg?view'
import PanelLeftCloseIcon from '@modrinth/assets/icons/panel-left-close.svg?view'
import PanelLeftOpenIcon from '@modrinth/assets/icons/panel-left-open.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import SearchIcon from '@modrinth/assets/icons/search.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { defineMessages } from '../../composables/i18n.ts'
import { IconSchema } from '../../icons/Icon.ts'
import { I18n } from '../../providers/i18n.ts'
import { commonMessages } from '../../utils/common-messages.ts'
import { forgivingSearch } from '../../utils/forgiving-search.ts'
import { Input } from '../base/inputs/Input.ts'
import { Tooltip } from '../floating/Tooltip.ts'
import { NewModal } from './NewModal.ts'
import { ScrollFadesMount } from './scroll-fades.ts'

const messages = defineMessages({
	expandSidebar: { id: 'modal.tabbed.expand-sidebar', defaultMessage: 'Expand sidebar' },
	collapseSidebar: { id: 'modal.tabbed.collapse-sidebar', defaultMessage: 'Collapse sidebar' },
	collapse: { id: 'modal.tabbed.collapse', defaultMessage: 'Collapse' },
})

/** One tab of a `TabbedModal`, in its sidebar under `category`. */
export const TabbedModalTab = Schema.Struct({
	value: Schema.String,
	label: Schema.String,
	icon: IconSchema,
	category: Schema.optional(Schema.String),
	badge: Schema.optional(Schema.String),
	/** Opens this address in the browser instead of showing a page, and is never selected. */
	href: Schema.optional(Schema.String),
})
export type TabbedModalTab = typeof TabbedModalTab.Type

/** Something on one of the tabs that the sidebar's search finds. */
export const TabbedModalSearchEntry = Schema.Struct({
	id: Schema.String,
	tab: Schema.String,
	title: Schema.String,
	description: Schema.optional(Schema.String),
	/** Other names people look for it by. */
	keywords: Schema.optional(Schema.Array(Schema.String)),
})
export type TabbedModalSearchEntry = typeof TabbedModalSearchEntry.Type

const Message = UiSchema.TaggedEnum({
	Hid: {},
	AfterHid: {},
	ClickedTab: { value: Schema.String },
	ClickedBack: {},
	PoppedHistory: {},
	ChangedOpen: { open: Schema.Boolean },
	ToggledRail: {},
	Resized: { width: Schema.Number },
	TypedSearch: { query: Schema.String },
	MovedResult: { to: Schema.Number },
	PickedResult: { tab: Schema.String, id: Schema.String },
})

export const TabbedModalEvents = UiSchema.TaggedEnum({
	/** The user asked to close it. The parent sets `open` false. */
	Hide: {},
	AfterHide: {},
	/** The user picked a tab, or the search result `found` on it. The parent sets `selected`. */
	Selected: { value: Schema.String, found: Schema.optional(Schema.String) },
})

const MAX_WIDTH = '1200px'
const MOBILE_MAX_WIDTH = 640
const RAIL_MAX_WIDTH = 900
const RESULTS_ID = 'tabbed-modal-results'
const resultId = (index: number) => `tabbed-modal-result-${index}`

// The window's width now and whenever it changes, for the layout.
export const ViewportWidth = Mount.makeStream('TabbedModalViewportWidth', { args: {} }, () =>
	Stream.callback<number>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const report = () => Queue.offerUnsafe(queue, window.innerWidth)
				report()
				window.addEventListener('resize', report, { passive: true })
				return () => window.removeEventListener('resize', report)
			}),
			(release) => Effect.sync(release),
		),
	).pipe(Stream.changes),
)

/**
 * While mounted, holds one browser history entry, so the phone's back gesture reaches the modal
 * first. Emits `popped` when it did, and puts the entry back; unmounting gives it up.
 */
export const HistoryEntryMount = Mount.makeStream('TabbedModalHistory', { args: {} }, () =>
	Stream.callback<'popped'>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const KEY = 'tabbedModal'
				const id = `${performance.now()}`
				const owns = () => window.history.state?.[KEY] === id
				const push = () => window.history.pushState({ ...window.history.state, [KEY]: id }, '')
				const onPop = () => {
					if (owns()) return
					push()
					Queue.offerUnsafe(queue, 'popped')
				}
				push()
				window.addEventListener('popstate', onPop)
				return () => {
					window.removeEventListener('popstate', onPop)
					if (owns()) window.history.back()
				}
			}),
			(release) => Effect.sync(release),
		),
	),
)

/** A gradient at a scroller's edge, shown while more is hidden past it: see `ScrollFadesMount`. */
const FADES = {
	sidebarTop:
		'pointer-events-none absolute top-0 right-0 left-0 z-10 h-4 max-h-0 bg-linear-to-b from-surface-3 to-transparent opacity-0 transition-all duration-200 ease-out group-data-[fade-top]:max-h-4 group-data-[fade-top]:opacity-100',
	contentTop:
		'pointer-events-none absolute top-0 right-0 left-0 z-10 h-4 max-h-0 bg-linear-to-b from-surface-2 to-transparent opacity-0 transition-all duration-200 ease-out group-data-[fade-top]:max-h-4 group-data-[fade-top]:opacity-100',
	contentBottom:
		'pointer-events-none absolute right-0 bottom-0 left-0 z-10 h-14 max-h-0 bg-linear-to-t from-surface-2 to-transparent opacity-0 transition-all duration-200 ease-out group-data-[fade-bottom]:max-h-14 group-data-[fade-bottom]:opacity-100',
	railDivider:
		'pointer-events-none absolute inset-x-0 bottom-0 z-10 h-px bg-surface-5 opacity-0 transition-opacity duration-200 ease-out group-data-[fade-bottom]:opacity-100 group-data-[fade-top]:opacity-100',
	sidebarDivider:
		'pointer-events-none absolute -inset-x-4 bottom-0 z-10 h-px bg-surface-5 opacity-0 transition-opacity duration-200 ease-out group-data-[fade-bottom]:opacity-100 group-data-[fade-top]:opacity-100',
}

const BADGE_CLASS =
	'shrink-0 rounded-full bg-surface-5 px-2 text-xs leading-5 font-medium text-secondary'
const RAIL_ITEM_CLASS =
	'relative flex h-11 w-full shrink-0 cursor-pointer items-center gap-2 overflow-hidden rounded-lg border-none px-4 text-left text-base leading-5 font-semibold no-underline transition-all active:scale-[0.97]'
const RAIL_TRANSITION = 'duration-200 ease-out motion-reduce:transition-none'

/**
 * The old `TabbedModal`: tabs in a sidebar beside the selected one's `content`, a rail of icons at
 * 900px or narrower (with no `footer`), and on a phone a list that opens each tab on its own page.
 * The parent owns `open` and `selected`; `hasFooter` and `hasBreadcrumb` say those slots are filled.
 * `search` adds a field over the tabs, whose results take the tabs' place while it has text.
 */
export const TabbedModal = Html.component({
	name: 'TabbedModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		header: Schema.String,
		tabs: Schema.Array(TabbedModalTab),
		selected: Schema.String,
		hasFooter: Schema.optional(Schema.Boolean),
		/** The `breadcrumb` slot leads the title, as `breadcrumb > header`. */
		hasBreadcrumb: Schema.optional(Schema.Boolean),
		/** On a phone, opens onto the selected tab's page instead of the list of tabs. */
		opensOnPage: Schema.optional(Schema.Boolean),
		/** The page fills the height at least, so it can end in a `SaveBanner` that stays in view. */
		fillsHeight: Schema.optional(Schema.Boolean),
		/** Keeps it open while something in it must finish. */
		disableClose: Schema.optional(Schema.Boolean),
		/** The rail has no room for it, so it goes with a `footer`. */
		search: Schema.optional(
			Schema.Struct({
				placeholder: Schema.String,
				noResults: Schema.String,
				entries: Schema.Array(TabbedModalSearchEntry),
			}),
		),
	}),
	model: Schema.Struct({
		width: Schema.NullOr(Schema.Number),
		railExpanded: Schema.Boolean,
		detail: Schema.Boolean,
		query: Schema.String,
		/** The result Enter picks. */
		activeResult: Schema.Number,
	}),
	message: Message,
	events: TabbedModalEvents,
	reads: { intl: I18n },
	slots: ['content', 'footer', 'breadcrumb'],
}).make({
	init: () => ({ width: null, railExpanded: false, detail: false, query: '', activeResult: 0 }),
	subscriptions: ({ props }) => [
		Subscription.make('open', props.open, (open) => Stream.make(Message.ChangedOpen({ open }))),
	],
	update: {
		Hid: ($) => $.emit(TabbedModalEvents.Hide()),
		AfterHid: ($) => $.evolve({ detail: false, query: '' }).emit(TabbedModalEvents.AfterHide()),
		ClickedTab: ($, { value }) =>
			$.evolve({ detail: true }).emit(TabbedModalEvents.Selected({ value })),
		ClickedBack: ($) => $.evolve({ detail: false }),
		ChangedOpen: ($, { open }) =>
			open ? $.evolve({ detail: $.props.opensOnPage === true }) : $.model,
		// The phone's back gesture steps from a page to the list, then closes.
		PoppedHistory: ($) =>
			$.model.detail ? $.evolve({ detail: false }) : $.emit(TabbedModalEvents.Hide()),
		ToggledRail: ($) => $.evolve({ railExpanded: (expanded) => !expanded }),
		Resized: ($, { width }) => $.evolve({ width }),
		TypedSearch: ($, { query }) => $.evolve({ query, activeResult: 0 }),
		MovedResult: ($, { to }) => $.evolve({ activeResult: to }),
		PickedResult: ($, { tab, id }) =>
			$.evolve({ detail: true, query: '' }).emit(
				TabbedModalEvents.Selected({ value: tab, found: id }),
			),
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const {
			open,
			header,
			tabs,
			selected,
			hasFooter = false,
			hasBreadcrumb = false,
			fillsHeight = false,
			disableClose = false,
			search,
		} = h.props
		const { width, railExpanded } = model
		const layout =
			width === null || width > RAIL_MAX_WIDTH
				? 'desktop'
				: width <= MOBILE_MAX_WIDTH
					? 'mobile'
					: hasFooter
						? 'desktop'
						: 'rail'
		const mobile = layout === 'mobile'
		const rail = layout === 'rail'
		const showDetail = mobile && model.detail
		const selectedTab = tabs.find((tab) => tab.value === selected)
		const headingId = 'tabbed-modal-heading'
		const startsCategory = (index: number) => {
			const category = tabs[index]?.category
			return category !== undefined && category !== tabs[index - 1]?.category
		}
		const startsGroup = (index: number) => {
			const tab = tabs[index]
			const previous = tabs[index - 1]
			if (tab === undefined || previous === undefined) return false
			return (
				tab.category !== previous.category ||
				(tab.href === undefined) !== (previous.href === undefined)
			)
		}
		const fadeClass = (visible: boolean) => [
			'transition-opacity',
			RAIL_TRANSITION,
			visible ? 'opacity-100' : 'opacity-0',
		]
		const dividerClass = [
			'mx-auto my-1 h-px shrink-0 bg-surface-5 transition-[width]',
			RAIL_TRANSITION,
			railExpanded ? 'w-full' : 'w-8',
		]
		const gridClass = mobile
			? 'flex flex-1 flex-col'
			: rail
				? [
						'grid flex-1 transition-[grid-template-columns]',
						RAIL_TRANSITION,
						railExpanded ? 'grid-cols-[250px_minmax(0,1fr)]' : 'grid-cols-[76px_minmax(0,1fr)]',
					]
				: 'grid flex-1 grid-cols-[250px_minmax(0,1fr)]'
		const sidebarClass = mobile
			? 'flex-1 gap-4 p-4'
			: rail
				? 'py-3'
				: hasFooter
					? 'gap-2 px-4 pt-4 pb-2'
					: 'gap-2 px-4 pt-4'
		const tabColors = (isSelected: boolean) =>
			isSelected
				? 'bg-button-bgSelected font-semibold text-button-textSelected'
				: 'bg-transparent text-primary hover:bg-surface-4 hover:text-contrast'

		// A tab with an address is a link, and picks nothing.
		const tabElement = (tab: TabbedModalTab) =>
			tab.href === undefined
				? h.button.attr('type', 'button').on('click', Message.ClickedTab({ value: tab.value }))
				: h.a.attrs({ href: tab.href, target: '_blank', rel: 'noopener noreferrer' })

		const railTab = (tab: TabbedModalTab, index: number) => {
			const isSelected = tab.href === undefined && tab.value === selected
			return [
				startsGroup(index)
					? h.div
							.key(`divider-${tab.value}`)
							.attr('aria-hidden', 'true')
							.class(...dividerClass)
					: false,
				startsCategory(index)
					? h.div
							.key(`category-${tab.value}`)
							.attr('aria-hidden', railExpanded ? undefined : 'true')
							.class(
								'grid shrink-0 transition-[grid-template-rows,opacity]',
								RAIL_TRANSITION,
								railExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0',
							)
							.children(
								h.div
									.class('overflow-hidden')
									.children(
										h.div
											.class(
												'truncate px-4 pt-1 pb-1.5 text-sm leading-5 font-extrabold text-secondary uppercase',
											)
											.children(tab.category),
									),
							)
					: false,
				Tooltip(h, {
					key: tab.value,
					side: 'right',
					text: railExpanded ? undefined : tab.label,
					trigger: tabElement(tab)
						.attrs({
							'aria-label': tab.badge === undefined ? tab.label : `${tab.label} (${tab.badge})`,
							'aria-current': isSelected ? 'page' : undefined,
						})
						.class(RAIL_ITEM_CLASS, tabColors(isSelected))
						.children(
							tab.icon(h).class('size-5 shrink-0'),
							h.span
								.attr('aria-hidden', 'true')
								.class('min-w-0 flex-1 truncate', ...fadeClass(railExpanded))
								.children(tab.label),
							tab.href !== undefined &&
								RightArrowIcon(h)
									.attr('aria-hidden', 'true')
									.class('size-4 shrink-0', ...fadeClass(railExpanded)),
							tab.badge !== undefined && [
								h.span
									.attr('aria-hidden', 'true')
									.class(BADGE_CLASS, ...fadeClass(railExpanded))
									.children(tab.badge),
								h.span
									.attr('aria-hidden', 'true')
									.class(
										'absolute top-2 left-[30px] size-2 rounded-full bg-secondary',
										...fadeClass(!railExpanded),
									),
							],
						),
				}),
			] as const
		}

		const desktopTab = (tab: TabbedModalTab, index: number) => {
			const isSelected = tab.href === undefined && tab.value === selected
			return [
				startsCategory(index)
					? h.div
							.key(`category-${tab.value}`)
							.class(
								'shrink-0 truncate pb-1.5 text-sm leading-5 font-extrabold text-secondary uppercase',
								index > 0 && 'mt-3',
							)
							.children(tab.category)
					: false,
				Tooltip(h, {
					key: tab.value,
					truncated: true,
					text: tab.label,
					trigger: tabElement(tab)
						.attrs({ 'aria-current': isSelected ? 'page' : undefined })
						.class(
							'flex min-w-0 shrink-0 scroll-my-8 cursor-pointer items-center gap-2 rounded-lg border-none px-4 py-2.5 text-left text-base leading-5 font-semibold no-underline transition-all active:scale-[0.97]',
							tabColors(isSelected),
						)
						.children(
							tab.icon(h).class('size-5 shrink-0', isSelected && 'text-(--color-selected-icon)'),
							h.span.class('min-w-0 flex-1 truncate').children(tab.label),
							tab.badge !== undefined && h.span.class(BADGE_CLASS).children(tab.badge),
							tab.href !== undefined && RightArrowIcon(h).class('ml-auto size-4 shrink-0'),
						),
				}),
			] as const
		}

		const mobileList = () => {
			const groups: Array<Array<{ tab: TabbedModalTab; index: number }>> = []
			tabs.forEach((tab, index) => {
				if (index === 0 || startsGroup(index)) groups.push([])
				groups[groups.length - 1]?.push({ tab, index })
			})
			return groups.map((group, groupIndex) =>
				h.div
					.key(`group-${groupIndex}`)
					.class('flex shrink-0 flex-col gap-2')
					.children(
						group[0]?.tab.category !== undefined &&
							startsCategory(group[0].index) &&
							h.div
								.class('truncate px-4 text-sm leading-5 font-extrabold text-secondary uppercase')
								.children(group[0].tab.category),
						h.div
							.class(
								'flex flex-col overflow-hidden rounded-2xl border border-solid border-surface-5 bg-surface-2',
							)
							.children(
								group.map(({ tab }, rowIndex) =>
									tabElement(tab)
										.key(tab.value)
										.class(
											'flex min-h-[52px] w-full cursor-pointer items-center gap-3.5 border-0 border-solid border-surface-4 bg-transparent py-0 pr-3.5 pl-4 text-left text-base font-semibold text-contrast no-underline transition-colors hover:bg-surface-3 active:bg-surface-4',
											rowIndex < group.length - 1 && 'border-b',
										)
										.children(
											tab.icon(h).class('size-5 shrink-0 text-primary'),
											h.span.class('min-w-0 flex-1 truncate').children(tab.label),
											tab.badge !== undefined && h.span.class(BADGE_CLASS).children(tab.badge),
											(tab.href === undefined ? ChevronRightIcon(h) : ArrowUpRightIcon(h))
												.class('size-[18px] shrink-0 text-secondary')
												.attr('aria-hidden', 'true'),
										),
								),
							),
					),
			)
		}

		const tabOf = (value: string) => tabs.find((tab) => tab.value === value)
		const searching = search !== undefined && model.query.trim() !== ''
		const results = searching
			? forgivingSearch(
					search.entries.map((entry) => ({ ...entry, place: tabOf(entry.tab)?.label })),
					model.query,
				)
			: []
		const active = Math.min(model.activeResult, results.length - 1)
		const pick = ({ tab, id }: TabbedModalSearchEntry) => Message.PickedResult({ tab, id })
		const searchField =
			search !== undefined &&
			!rail &&
			Input(h, {
				key: 'search',
				type: 'search',
				icon: SearchIcon,
				value: model.query,
				placeholder: search.placeholder,
				autocomplete: 'off',
				wrapperClass: 'mb-3 w-full shrink-0',
				inputAttrs: {
					'aria-label': search.placeholder,
					role: 'combobox',
					'aria-expanded': searching ? 'true' : 'false',
					'aria-controls': searching ? RESULTS_ID : undefined,
					'aria-activedescendant': active >= 0 ? resultId(active) : undefined,
				},
				onInput: (value) => Message.TypedSearch({ query: String(value ?? '') }),
				input: (input) =>
					input.on(
						'keydown',
						({ key, composing }) => {
							if (composing) return undefined
							const result = results[active]
							if (key === 'Escape' && model.query !== '') return Message.TypedSearch({ query: '' })
							if (result === undefined) return undefined
							if (key === 'Enter') return pick(result)
							if (key === 'ArrowDown')
								return Message.MovedResult({ to: (active + 1) % results.length })
							if (key === 'ArrowUp')
								return Message.MovedResult({ to: (active || results.length) - 1 })
							return undefined
						},
						{ preventDefault: true },
					),
			})
		const resultList = () =>
			h.div
				.attrs({ id: RESULTS_ID, role: 'listbox', 'aria-label': search?.placeholder })
				.class(
					'tabbed-modal-scrollbar -mr-3 flex h-full flex-col gap-1 overflow-y-auto overscroll-contain pr-3 pb-4',
				)
				.onMount(ScrollFadesMount({ selected: resultId(active) }))
				.children(
					results.length === 0 &&
						h.p.class('m-0 px-4 py-2 text-sm text-secondary').children(search?.noResults),
					results.map((result, index) => {
						const tab = tabOf(result.tab)
						return h.button
							.key(`${result.tab}-${result.id}`)
							.attrs({
								type: 'button',
								id: resultId(index),
								role: 'option',
								tabindex: '-1',
								'aria-selected': index === active ? 'true' : 'false',
							})
							.class(
								'flex shrink-0 cursor-pointer flex-col gap-0.5 rounded-lg border-none px-4 py-2 text-left hover:bg-surface-4',
								index === active ? 'bg-surface-4' : 'bg-transparent',
							)
							.on('click', pick(result))
							.children(
								h.span
									.class('text-base leading-5 font-semibold text-contrast')
									.children(result.title),
								tab !== undefined &&
									tab.label !== result.title &&
									h.span
										.class('flex items-center gap-1.5 text-sm leading-5 text-secondary')
										.children(
											tab.icon(h).class('size-3.5 shrink-0').attr('aria-hidden', 'true'),
											tab.label,
										),
							)
					}),
				)

		const tabList = () =>
			mobile
				? h.nav
						.class(
							'tabbed-modal-scrollbar flex h-full flex-col gap-4 overflow-y-auto overscroll-contain',
						)
						.onMount(ScrollFadesMount({}))
						.children(mobileList(), h.slots.footer)
				: h.nav
						.class(
							rail
								? 'tabbed-modal-scrollbar flex h-full flex-col gap-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pb-2'
								: 'tabbed-modal-scrollbar -mr-3 flex h-full flex-col gap-1 overflow-y-auto overscroll-contain pr-3 pb-4',
						)
						.onMount(ScrollFadesMount({ selected }))
						.children(
							tabs.flatMap((tab, index) => (rail ? railTab(tab, index) : desktopTab(tab, index))),
						)

		return NewModal(h, {
			props: {
				open,
				...(hasBreadcrumb ? {} : { header }),
				maxWidth: MAX_WIDTH,
				width: MAX_WIDTH,
				noPadding: true,
				hideHeader: mobile,
				mobileSheet: true,
				disableClose,
				bodyClass: [
					'!bg-surface-3 [&>[data-modal-content]]:flex [&>[data-modal-content]]:flex-1',
					!mobile && '!rounded-xl',
					!mobile && 'h-[min(1024px,calc(100dvh-6rem))]',
				]
					.filter(Boolean)
					.join(' '),
				...(mobile ? { ariaLabelledby: headingId } : {}),
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => Message.AfterHid() },
			slots: {
				title:
					hasBreadcrumb &&
					h.span
						.class('flex min-w-0 items-center gap-2.5 text-2xl font-semibold text-primary')
						.children(
							h.span.class('flex min-w-0 items-center gap-2.5').children(h.slots.breadcrumb),
							ChevronRightIcon(h).class('size-6 shrink-0').attr('aria-hidden', 'true'),
							h.span.class('text-contrast').children(header),
						),
				body: h.div.class('flex min-h-0 min-w-0 flex-1 flex-col').children(
					mobile &&
						open &&
						h.span
							.key('history')
							.class('hidden')
							.onMount(HistoryEntryMount({}).pipe(Mount.map(() => Message.PoppedHistory()))),
					mobile &&
						h.div
							.attr('data-sheet-drag-handle', '')
							.class(
								'flex touch-none items-center gap-3 border-0 border-b border-solid border-surface-5 pt-2.5 pr-4 pb-4',
								showDetail ? 'pl-3' : 'pl-5',
							)
							.children(
								showDetail &&
									h.button
										.attrs({
											type: 'button',
											'aria-label': intl.formatMessage(commonMessages.backButton),
										})
										.class(
											'flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border-none bg-transparent text-contrast transition-all hover:bg-surface-4 active:scale-95',
										)
										.on('click', Message.ClickedBack())
										.children(ChevronLeftIcon(h).class('size-6').attr('aria-hidden', 'true')),
								h.div
									.class('flex min-h-[52px] min-w-0 flex-1 flex-col justify-center gap-0.5')
									.children(
										(hasBreadcrumb || showDetail) &&
											h.span
												.class(
													'flex min-w-0 items-center gap-1.5 truncate text-sm font-semibold text-secondary',
												)
												.children(hasBreadcrumb ? h.slots.breadcrumb : header),
										h.h2
											.attr('id', headingId)
											.class('m-0 truncate text-2xl leading-[30px] font-semibold text-contrast')
											.children(showDetail ? (selectedTab?.label ?? '') : header),
									),
								h.button
									.attrs({
										type: 'button',
										'aria-label': intl.formatMessage(commonMessages.closeButton),
									})
									.class(
										'flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border-none bg-surface-4 text-primary transition-all hover:text-contrast active:scale-95 disabled:cursor-not-allowed disabled:opacity-50',
									)
									.disabled(disableClose)
									.on('click', Message.Hid())
									.children(XIcon(h).class('size-5').attr('aria-hidden', 'true')),
							),
					h.div
						.class(
							'relative min-h-0 overflow-hidden',
							...(Array.isArray(gridClass) ? gridClass : [gridClass]),
						)
						.onMount(ViewportWidth({}).pipe(Mount.map((next) => Message.Resized({ width: next }))))
						.children(
							h.div
								.class(
									'relative flex min-h-0 min-w-0 flex-col bg-surface-3',
									sidebarClass,
									showDetail && 'hidden',
								)
								.children(
									!mobile &&
										h.div
											.attr('aria-hidden', 'true')
											.class(
												'pointer-events-none absolute inset-y-0 right-0 border-0 border-r border-solid border-surface-5',
											),
									rail &&
										h.div.class('flex shrink-0 flex-col gap-1 px-3 pb-1').children(
											Tooltip(h, {
												key: 'rail-toggle',
												side: 'right',
												text: railExpanded ? undefined : intl.formatMessage(messages.expandSidebar),
												trigger: h.button
													.attrs({
														type: 'button',
														'aria-label': intl.formatMessage(
															railExpanded ? messages.collapseSidebar : messages.expandSidebar,
														),
														'aria-expanded': railExpanded ? 'true' : 'false',
													})
													.class(
														RAIL_ITEM_CLASS,
														'bg-transparent text-primary hover:bg-surface-4 hover:text-contrast',
													)
													.on('click', Message.ToggledRail())
													.children(
														(railExpanded ? PanelLeftCloseIcon(h) : PanelLeftOpenIcon(h))
															.class('size-5 shrink-0')
															.attr('aria-hidden', 'true'),
														h.span
															.attr('aria-hidden', 'true')
															.class('min-w-0 flex-1 truncate', ...fadeClass(railExpanded))
															.children(intl.formatMessage(messages.collapse)),
													),
											}),
											h.div.attr('aria-hidden', 'true').class(...dividerClass),
										),
									searchField,
									h.div
										.class('group relative min-h-0 flex-1')
										.children(
											h.div.class(FADES.sidebarTop),
											searching ? resultList() : tabList(),
											h.div
												.attr('aria-hidden', 'true')
												.class(rail ? FADES.railDivider : FADES.sidebarDivider),
										),
									!mobile && h.slots.footer,
								),
							h.div
								.class(
									'group relative min-h-0 min-w-0 bg-surface-2',
									mobile && 'flex-1',
									mobile && !showDetail && 'hidden',
								)
								.children(
									h.div.class(FADES.contentTop),
									h.div
										.class(
											'tabbed-modal-scrollbar absolute inset-0 overflow-y-auto overscroll-contain',
										)
										.onMount(ScrollFadesMount({ page: selected }))
										.children(
											h.div
												.class(
													'min-h-full pt-6 pb-6',
													fillsHeight ? 'flex flex-col' : 'flow-root',
													mobile ? 'px-5' : 'px-6',
												)
												.children(h.slots.content),
										),
									h.div.class(FADES.contentBottom),
								),
						),
				),
			},
		})
	},
})
