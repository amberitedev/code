import './NavTabs.css'

import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { Tabs } from 'effect/ui/kit'

import { IconSchema } from '../../icons/Icon.ts'

// Icons compare by identity.
const Tab = Schema.Struct({
	label: Schema.String,
	href: Schema.String,
	shown: Schema.optional(Schema.Boolean),
	icon: Schema.optional(IconSchema),
	subpages: Schema.optional(Schema.Array(Schema.String)),
})

export type NavTab = typeof Tab.Type

const Message = UiSchema.TaggedEnum({
	ChangedRoute: {},
	ClickedTab: { index: Schema.Number },
	Navigated: { outcome: Router.Outcome },
	SelectedLocalTab: { value: Schema.String },
	HoveredTab: { index: Schema.Number },
})

export const NavTabsEvents = UiSchema.TaggedEnum({
	/** A tab was clicked in `local` mode. */
	TabClick: { index: Schema.Number },
	/** A tab was hovered or focused: the old `onHover` of each link, for prefetching. */
	TabHover: { index: Schema.Number },
})

/**
 * Navigates to a tab's link one frame after the click, so the highlight's slide is on screen
 * before the next page starts to render. `NavTabs` provides it over the platform's Router.
 */
export class NavTabsNavigate extends Command.Service<NavTabsNavigate>()('ui/NavTabs/Navigate', {
	args: { href: Schema.String, replace: Schema.Boolean },
	success: Router.Outcome,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Router.Router,
			(router) =>
				({ href, replace }) =>
					// A timeout from inside a frame callback runs after that frame has been painted.
					Effect.callback<void>((resume) => {
						let timeout: ReturnType<typeof setTimeout> | undefined
						const frame = requestAnimationFrame(() => {
							timeout = setTimeout(() => resume(Effect.void))
						})
						return Effect.sync(() => {
							cancelAnimationFrame(frame)
							clearTimeout(timeout)
						})
					}).pipe(Effect.andThen(router.navigate(href, { replace }))),
		),
	)
}

type Props = {
	readonly links: ReadonlyArray<NavTab>
	readonly route?: string | undefined
	readonly query?: string | undefined
	readonly mode?: 'navigation' | 'local' | undefined
	readonly activeIndex?: number | undefined
}

const shownLinks = (links: ReadonlyArray<NavTab>) => links.filter((link) => link.shown ?? true)

const computeActiveIndex = ({ links, route = '/', query, mode, activeIndex }: Props) => {
	const filtered = shownLinks(links)
	if (mode === 'local' && activeIndex !== undefined) {
		return { index: Math.min(activeIndex, filtered.length - 1), isSubpage: false }
	}
	const url = new URL(route, 'http://local')
	const decodedPath = decodeURIComponent(url.pathname)
	let subpageIndex = -1
	for (let i = filtered.length - 1; i >= 0; i--) {
		const link = filtered[i]
		if (link === undefined) continue
		const decodedHref = decodeURIComponent(link.href.split('?')[0] ?? '')
		if (query) {
			const queryValue = url.searchParams.get(query)
			if (queryValue === link.href || (!queryValue && !link.href)) {
				return { index: i, isSubpage: false }
			}
			continue
		}
		if (decodedPath === decodedHref) return { index: i, isSubpage: false }
		const isSubpageMatch =
			(decodedPath.startsWith(decodedHref) &&
				(decodedPath.length === decodedHref.length || decodedPath[decodedHref.length] === '/')) ||
			link.subpages?.some((subpage) => decodedPath.includes(subpage))
		if (isSubpageMatch && subpageIndex === -1) subpageIndex = i
	}
	return { index: subpageIndex, isSubpage: subpageIndex !== -1 }
}

const linkTarget = (link: NavTab, route: string, query: string | undefined) => {
	if (!query) return link.href
	const path = new URL(route, 'http://local').pathname
	return link.href ? `${path}?${query}=${link.href}` : path
}

/**
 * The pill-shaped tab bar on the kit's `Tabs`: links to `href`s in `navigation` mode, or picks
 * with `activeIndex` and `TabClick` in `local` mode. It shows nothing with fewer than two tabs.
 * `class` goes on the scroll wrapper with `pageNav`, else on the bar.
 */
export const NavTabs = Html.component({
	name: 'NavTabs',
	props: Schema.Struct({
		links: Schema.Array(Tab),
		route: Schema.optional(Schema.String),
		replace: Schema.optional(Schema.Boolean),
		query: Schema.optional(Schema.String),
		mode: Schema.optional(Schema.Literals(['navigation', 'local'])),
		activeIndex: Schema.optional(Schema.Number),
		pageNav: Schema.optional(Schema.Boolean),
		class: Schema.optional(Schema.String),
	}),
	// The tab clicked while its page loads, so the highlight moves before the route does.
	model: Schema.Struct({ pending: Schema.NullOr(Schema.Number) }),
	message: Message,
	events: NavTabsEvents,
})
	.make({
		init: () => ({ pending: null }),
		update: {
			ChangedRoute: ($) => $.evolve({ pending: null }),
			ClickedTab: ($, { index }) => {
				const link = shownLinks($.props.links)[index]
				if (link === undefined) return $.model
				return $.evolve({ pending: index }).run(
					NavTabsNavigate.make({
						href: linkTarget(link, $.props.route ?? '/', $.props.query),
						replace: $.props.replace ?? false,
					}).pipe(Command.map((outcome) => Message.Navigated({ outcome }))),
				)
			},
			// A navigation that a block stopped puts the pill back.
			Navigated: ($, { outcome }) =>
				outcome === 'blocked' ? $.evolve({ pending: null }) : $.model,
			SelectedLocalTab: ($, { value }) => {
				const index = shownLinks($.props.links).findIndex((link) => link.href === value)
				return index === -1 ? $.model : $.emit(NavTabsEvents.TabClick({ index }))
			},
			HoveredTab: ($, { index }) => $.emit(NavTabsEvents.TabHover({ index })),
		},
		subscriptions: ({ props }) => [
			Subscription.make('route', props.route ?? '/', () => Stream.make(Message.ChangedRoute())),
		],
		view: (h, model) => {
			const { links, route = '/', query, mode = 'navigation', pageNav = false } = h.props
			const filtered = shownLinks(links)
			if (filtered.length < 2) return h.div.class('contents')
			const navigation = mode === 'navigation'
			const computed = computeActiveIndex(h.props)
			const active = model.pending ?? computed.index
			const subpage = model.pending === null && computed.isSubpage
			const path = decodeURIComponent(new URL(route, 'http://local').pathname)
			const label = (link: NavTab, color: string, iconColor = color) => [
				link.icon?.(h).class('tab-color size-5', navigation && 'hidden sm:block', iconColor),
				h.span.class('tab-color text-nowrap', color).children(link.label),
			]
			const tabClass = [
				'navtab-link no-click-animation button-animation z-[1] flex flex-row items-center gap-2 border-0 bg-transparent px-4 py-2.5 font-semibold',
				'cursor-pointer focus:rounded-full',
			]

			const bar = Tabs(h, {
				props: {
					value: filtered[active]?.href ?? null,
					tabs: filtered.map((link) => ({ value: link.href })),
				},
				onEmit: {
					Selected: ({ value }) => (navigation ? undefined : Message.SelectedLocalTab({ value })),
				},
				view: (tabs) =>
					tabs
						.list(
							tabs.root(
								h.nav.class(
									'relative flex w-fit gap-2 rounded-full bg-bg-raised p-[3px] text-xs font-semibold sm:text-base sm:leading-5',
									navigation && 'card-shadow border border-solid border-divider',
									!pageNav && h.props.class,
								),
							),
						)
						.children(
							...filtered.map((link, index) => {
								if (!navigation) {
									return tabs
										.tab({ element: h.button.key(link.href).class(...tabClass), value: link.href })
										.children(...label(link, 'text-contrast', 'text-secondary'))
								}
								const href = linkTarget(link, route, query)
								const linkPath = decodeURIComponent(new URL(href, 'http://local').pathname)
								// RouterLink's classes. A layout's index tab stays active on its child pages,
								// which a path under the link's approximates.
								const exact = linkPath === path
								const current = exact || path.startsWith(`${linkPath}/`)
								return tabs
									.tab({
										element: h.a
											.key(link.href)
											.attrs({
												href,
												draggable: 'false',
												'aria-current': exact ? 'page' : undefined,
											})
											.class(
												...tabClass,
												current && 'router-link-active',
												exact && 'router-link-exact-active',
											)
											.on(
												'click',
												({ button, meta, alt, ctrl, shift }) =>
													button === 0 && !meta && !alt && !ctrl && !shift
														? Message.ClickedTab({ index })
														: undefined,
												{ preventDefault: true },
											)
											.on('pointerenter', Message.HoveredTab({ index }))
											.on('focus', Message.HoveredTab({ index })),
										value: link.href,
									})
									.children(...label(link, 'text-contrast', 'text-secondary'))
							}),
							tabs
								.indicator(
									h.div
										.class(
											'navtabs-highlight pointer-events-none absolute inset-0 z-[2]',
											subpage ? 'bg-button-bg' : 'bg-button-bgSelected',
										)
										.attr('aria-hidden', 'true'),
								)
								?.children(
									// The selected look lives in a copy of the labels inside the clipped
									// highlight, so the real labels never change and the text flips exactly
									// where it covers them.
									!subpage &&
										h.div.class('absolute inset-0 flex gap-2 p-[3px]').children(
											...filtered.map((link) =>
												h.span
													.key(link.href)
													.class('flex flex-row items-center gap-2 px-4 py-2.5')
													.children(...label(link, 'text-button-textSelected')),
											),
										),
								),
						),
			})
			return pageNav
				? h.div.class('-mx-6 -mt-2 mb-1 overflow-x-auto px-6 py-2', h.props.class).children(bar)
				: bar
		},
	})
	.pipe(Component.provide(NavTabsNavigate.layer))
