import './NavTabs.css'

import { Effect, Queue, Schema, Stream } from 'effect'
import { Command, Component, Mount, Router, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import type { Icon } from '../../icons/Icon.ts'
import { Transition, type TransitionHook } from '../../transition.ts'

const scoped = 'data-v-eae32096'

// Icons compare by identity.
const IconSchema = Schema.declare((u: unknown): u is Icon => typeof u === 'function')

const Tab = Schema.Struct({
	label: Schema.String,
	href: Schema.String,
	shown: Schema.optional(Schema.Boolean),
	icon: Schema.optional(IconSchema),
	subpages: Schema.optional(Schema.Array(Schema.String)),
})

export type NavTab = typeof Tab.Type

const Rect = Schema.Struct({
	left: Schema.Number,
	top: Schema.Number,
	width: Schema.Number,
	height: Schema.Number,
})

type Rect = typeof Rect.Type

const Message = UiSchema.TaggedEnum({
	Measured: { rects: Schema.Array(Schema.NullOr(Rect)) },
	ChangedRoute: { route: Schema.String },
	ChangedActiveIndex: {},
	ChangedLinks: { key: Schema.String },
	ClickedTab: { index: Schema.Number },
	Navigated: { outcome: Router.Outcome },
	ClickedLocalTab: { index: Schema.Number },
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
 * before the next page starts to render. The app provides `NavTabsNavigate.layer`.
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

// The highlight covers the whole bar and is clipped down to one tab, so each of its edges can move
// on its own without resizing anything.
const clipTo = (left: number, top: number, right: number, bottom: number) =>
	`inset(${top}px calc(100% - ${right}px) calc(100% - ${bottom}px) ${left}px round 9999px)`

const measure = (nav: HTMLElement) =>
	Array.from(nav.querySelectorAll<HTMLElement>('.button-animation'), (el) => ({
		left: el.offsetLeft,
		top: el.offsetTop,
		width: el.offsetWidth,
		height: el.offsetHeight,
	}))

// Tab boxes, from the ResizeObserver (which also reports once on mount, when layout is already
// clean) and again after the tabs change.
const MeasureTabs = Mount.makeStream(
	'NavTabsMeasure',
	{ args: { key: Schema.String } },
	(nav: HTMLElement, _args, changes) =>
		Stream.callback<typeof Message.Type>((queue) =>
			Effect.gen(function* () {
				const report = () => Queue.offerUnsafe(queue, Message.Measured({ rects: measure(nav) }))
				const observer = yield* Effect.acquireRelease(
					Effect.sync(() => new ResizeObserver(report)),
					(observer) => Effect.sync(() => observer.disconnect()),
				)
				observer.observe(nav)
				yield* Effect.forkScoped(Stream.runForEach(changes, () => Effect.sync(report)))
			}),
		),
)

// How long each edge of the highlight takes to move, and how long the trailing edge waits first.
const EDGE_MS = 80
const TRAIL_DELAY_MS = 175

/**
 * Moves the highlight between tabs.
 *
 * THE PILL MUST SLIDE. Its leading edge moves to the new tab first and its trailing edge follows,
 * so the highlight stretches across and then closes up. Do not replace this with a FLIP animation,
 * a transform scale, a fade, or a jump: scaling squashes the rounded ends and reads as the
 * highlight flipping over. Keep it off layout properties (left, right, width); clip-path keeps the
 * slide without them.
 */
const SlideHighlight = Mount.make(
	'NavTabsSlide',
	{ args: { ...Rect.fields, animate: Schema.Boolean } },
	(slider: HTMLElement, first, changes) =>
		Effect.gen(function* () {
			let previous: Rect = first
			let animation: Animation | undefined
			// Runs until the element goes, which interrupts it and cancels a running slide.
			yield* Stream.runForEach(changes, (next) =>
				Effect.sync(() => {
					const from = previous
					previous = next
					const moved =
						from.left !== next.left ||
						from.top !== next.top ||
						from.width !== next.width ||
						from.height !== next.height
					if (!moved) return
					animation?.cancel()
					animation = undefined
					if (!next.animate || !from.width || !next.width || !next.height) return
					const a = {
						left: from.left,
						top: from.top,
						right: from.left + from.width,
						bottom: from.top + from.height,
					}
					const b = {
						left: next.left,
						top: next.top,
						right: next.left + next.width,
						bottom: next.top + next.height,
					}
					// The edge facing the direction of travel leads; the other one waits.
					const movingRight = b.left >= a.left
					const movingDown = b.top >= a.top
					const stretched = clipTo(
						movingRight ? a.left : b.left,
						movingDown ? a.top : b.top,
						movingRight ? b.right : a.right,
						movingDown ? b.bottom : a.bottom,
					)
					const duration = TRAIL_DELAY_MS + EDGE_MS
					const easing = 'cubic-bezier(0.4, 0, 0.2, 1)'
					animation = slider.animate(
						[
							{ clipPath: clipTo(a.left, a.top, a.right, a.bottom), easing },
							{ clipPath: stretched, offset: EDGE_MS / duration, easing: 'linear' },
							{ clipPath: stretched, offset: TRAIL_DELAY_MS / duration, easing },
							{ clipPath: clipTo(b.left, b.top, b.right, b.bottom) },
						],
						{ duration },
					)
				}),
			).pipe(Effect.andThen(Effect.never), Effect.ensuring(Effect.sync(() => animation?.cancel())))
			return Component.noop
		}),
)

const runCollapseAnimation = (
	animateCollapse: boolean,
	el: Element,
	collapsing: boolean,
	done: () => void,
) => {
	if (
		!animateCollapse ||
		!(el instanceof HTMLElement) ||
		window.matchMedia('(prefers-reduced-motion: reduce)').matches
	) {
		done()
		return
	}
	const parentGap = el.parentElement
		? parseFloat(getComputedStyle(el.parentElement).rowGap) || 0
		: 0
	const expanded = { height: `${el.offsetHeight}px`, marginBottom: '0px', opacity: 1 }
	const collapsed = { height: '0px', marginBottom: `-${parentGap}px`, opacity: 0 }
	el.style.overflow = 'hidden'
	const animation = el.animate(collapsing ? [expanded, collapsed] : [collapsed, expanded], {
		duration: 200,
		easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
	})
	animation.onfinish = () => {
		el.style.overflow = ''
		done()
	}
}

type Props = {
	readonly links: ReadonlyArray<NavTab>
	readonly route?: string | undefined
	readonly query?: string | undefined
	readonly mode?: 'navigation' | 'local' | undefined
	readonly activeIndex?: number | undefined
}

const shownLinks = (links: ReadonlyArray<NavTab>) => links.filter((link) => link.shown ?? true)
const linksKeyOf = (links: ReadonlyArray<NavTab>) =>
	shownLinks(links)
		.map((link) => `${link.href} ${link.label}`)
		.join('|')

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
 * The pill-shaped tab bar. In `navigation` mode each tab links to its `href` and the tab matching
 * `route` (the current URL, `AppRoute.print(route)`) is highlighted; in `local` mode the owner
 * picks with `activeIndex` and hears `TabClick`. Nothing shows with fewer than two tabs.
 *
 * `class` goes where the old attributes did: the scroll wrapper with `pageNav`, else the bar.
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
		/** Collapses the tabs in and out instead of jumping when filtering leaves a single tab. */
		animateCollapse: Schema.optional(Schema.Boolean),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		active: Schema.Number,
		subpage: Schema.Boolean,
		rects: Schema.Array(Schema.NullOr(Rect)),
		ready: Schema.Boolean,
		slider: Rect,
		animate: Schema.Boolean,
		linksKey: Schema.String,
	}),
	message: Message,
	events: NavTabsEvents,
}).make({
	init: ($) => {
		const { index, isSubpage } = computeActiveIndex($.props)
		return {
			active: index,
			subpage: isSubpage,
			rects: [],
			ready: false,
			slider: { left: 0, top: 0, width: 0, height: 0 },
			animate: false,
			linksKey: linksKeyOf($.props.links),
		}
	},
	update: ($, message) => {
		const position = (
			model: typeof $.model,
			animate: boolean,
			rects: ReadonlyArray<Rect | null> = model.rects,
		) => {
			const next = rects[model.active]
			return next ? { ...model, rects, slider: next, ready: true, animate } : { ...model, rects }
		}
		const setActive = (
			model: typeof $.model,
			{ index, isSubpage }: { index: number; isSubpage: boolean },
		) => {
			const changed = index !== model.active
			const next = { ...model, active: index, subpage: isSubpage }
			return index !== -1 && changed ? position(next, true) : next
		}
		const mode = $.props.mode ?? 'navigation'
		return Message.match(message, {
			Measured: ({ rects }) =>
				$.model.active === -1 ? $.evolve({ rects }) : $.set(position($.model, false, rects)),
			ChangedRoute: ({ route }) =>
				mode === 'navigation'
					? $.set(setActive($.model, computeActiveIndex({ ...$.props, route })))
					: $.model,
			ChangedActiveIndex: () =>
				mode === 'local' ? $.set(setActive($.model, computeActiveIndex($.props))) : $.model,
			ChangedLinks: ({ key }) =>
				key === $.model.linksKey
					? $.model
					: $.set(setActive({ ...$.model, rects: [], linksKey: key }, computeActiveIndex($.props))),
			ClickedTab: ({ index }) => {
				const link = shownLinks($.props.links)[index]
				if (link === undefined) return $.model
				return $.set(setActive($.model, { index, isSubpage: false })).run(
					NavTabsNavigate.make({
						href: linkTarget(link, $.props.route ?? '/', $.props.query),
						replace: $.props.replace ?? false,
					}).pipe(Command.map((outcome) => Message.Navigated({ outcome }))),
				)
			},
			// A navigation that a block stopped puts the pill back.
			Navigated: ({ outcome }) =>
				outcome === 'blocked' ? $.set(setActive($.model, computeActiveIndex($.props))) : $.model,
			ClickedLocalTab: ({ index }) => $.emit(NavTabsEvents.TabClick({ index })),
			HoveredTab: ({ index }) => $.emit(NavTabsEvents.TabHover({ index })),
		})
	},
	subscriptions: ({ props }) => [
		Subscription.make('route', props.route ?? '/', (route) =>
			Stream.make(Message.ChangedRoute({ route })),
		),
		Subscription.make('activeIndex', props.activeIndex ?? -1, () =>
			Stream.make(Message.ChangedActiveIndex()),
		),
		Subscription.make('links', linksKeyOf(props.links), (key) =>
			Stream.make(Message.ChangedLinks({ key })),
		),
	],
	view: (h, model) => {
		const {
			links,
			route = '/',
			query,
			mode = 'navigation',
			pageNav = false,
			animateCollapse = false,
		} = h.props
		const filtered = shownLinks(links)
		const navigation = mode === 'navigation'
		// Once the highlight is drawn it carries the selected look itself, so labels under it stay put.
		const selectedWithoutHighlight = (index: number) =>
			!model.ready && model.active === index && !model.subpage
		const fallbackClasses = (index: number) =>
			!model.ready && model.active === index
				? ['rounded-full', model.subpage ? 'bg-button-bg' : 'bg-button-bgSelected']
				: []
		const colorClass = (index: number) =>
			selectedWithoutHighlight(index) ? 'text-button-textSelected' : 'text-secondary'
		const path = decodeURIComponent(new URL(route, 'http://local').pathname)
		const tabContent = (link: NavTab, index: number) => [
			link
				.icon?.(h)
				.attr(scoped, '')
				.class('tab-color', navigation && 'hidden sm:block', 'size-5', colorClass(index)),
			h.span
				.attr(scoped, '')
				.class('tab-color text-nowrap', colorClass(index))
				.children(link.label),
		]
		const tabClasses = (index: number) => [
			'navtab-link no-click-animation button-animation z-[1] flex flex-row items-center gap-2 px-4 py-2',
			!navigation && 'hover:cursor-pointer',
			'focus:rounded-full',
			...fallbackClasses(index),
		]
		const tabs = filtered.map((link, index) => {
			if (!navigation) {
				return h.div
					.key(link.href)
					.attr(scoped, '')
					.class(...tabClasses(index))
					.on('click', Message.ClickedLocalTab({ index }))
					.children(...tabContent(link, index))
			}
			const href = linkTarget(link, route, query)
			const linkPath = decodeURIComponent(new URL(href, 'http://local').pathname)
			// RouterLink's classes. A layout's index tab stays active on its child pages, which a
			// path under the link's approximates.
			const exact = linkPath === path
			const active = exact || path.startsWith(`${linkPath}/`)
			return h.a
				.key(link.href)
				.attr(scoped, '')
				.attrs({
					href,
					draggable: 'false',
					'aria-current': exact ? 'page' : undefined,
				})
				.class(
					...tabClasses(index),
					active && 'router-link-active',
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
				.on('focus', Message.HoveredTab({ index }))
				.children(...tabContent(link, index))
		})
		const slider =
			model.ready &&
			model.active !== -1 &&
			h.div
				.attr(scoped, '')
				.class(
					'pointer-events-none absolute inset-0 z-[2]',
					model.subpage ? 'bg-button-bg' : 'bg-button-bgSelected',
				)
				.style({
					clipPath: clipTo(
						model.slider.left,
						model.slider.top,
						model.slider.left + model.slider.width,
						model.slider.top + model.slider.height,
					),
				})
				.attr('aria-hidden', 'true')
				.onMount(SlideHighlight({ ...model.slider, animate: model.animate }))
				.children(
					// The selected look lives in a copy of the labels inside the clipped highlight, so
					// the real labels never change and the text flips exactly where it covers them.
					!model.subpage &&
						h.div
							.attr(scoped, '')
							.class('absolute inset-0 flex p-1')
							.children(
								...filtered.map((link) =>
									h.span
										.key(link.href)
										.attr(scoped, '')
										.class('flex flex-row items-center gap-2 px-4 py-2 text-button-textSelected')
										.children(
											link
												.icon?.(h)
												.attr(scoped, '')
												.class(
													'size-5 text-[--color-selected-icon]',
													navigation && 'hidden sm:block',
												),
											h.span.attr(scoped, '').class('text-nowrap').children(link.label),
										),
								),
							),
				)
		const nav = h.nav
			.attr(scoped, '')
			.class(
				'relative flex w-fit rounded-full bg-bg-raised p-1 text-xs sm:text-sm font-medium',
				navigation && 'card-shadow border border-solid border-divider',
				!pageNav && h.props.class,
			)
			.onMount(MeasureTabs({ key: model.linksKey }))
			.children(...tabs, slider)
		const onEnter: TransitionHook = (el, done) =>
			runCollapseAnimation(animateCollapse, el, false, done)
		const onLeave: TransitionHook = (el, done) =>
			runCollapseAnimation(animateCollapse, el, true, done)
		return Transition(h, {
			props: { css: false, onEnter, onLeave },
			view: (transition) =>
				transition.el(
					filtered.length > 1 &&
						h.div
							.attr(scoped, '')
							.class(
								pageNav
									? '-mx-6 -mt-2 mb-1 overflow-x-auto px-6 py-2'
									: animateCollapse
										? ''
										: 'contents',
								pageNav && h.props.class,
							)
							.children(nav),
				),
		})
	},
})
