<template>
	<Transition :css="false" @enter="onCollapseEnter" @leave="onCollapseLeave">
		<div
			v-if="filteredLinks.length > 1"
			:class="
				pageNav ? '-mx-6 -mt-2 mb-1 overflow-x-auto px-6 py-2' : animateCollapse ? '' : 'contents'
			"
			v-bind="pageNav ? $attrs : {}"
		>
			<nav
				ref="scrollContainer"
				class="relative flex w-fit rounded-full bg-bg-raised p-1 text-xs sm:text-sm font-medium"
				:class="{
					'card-shadow border border-solid border-divider': mode === 'navigation',
				}"
				v-bind="pageNav ? {} : $attrs"
			>
				<template v-if="mode === 'navigation'">
					<RouterLink
						v-for="(link, index) in filteredLinks"
						v-show="link.shown ?? true"
						:key="link.href"
						ref="tabLinkElements"
						:replace="replace"
						draggable="false"
						:to="linkTarget(link)"
						class="navtab-link no-click-animation button-animation z-[1] flex flex-row items-center gap-2 px-4 py-2 focus:rounded-full"
						:class="getSSRFallbackClasses(index)"
						@click.capture="onLinkClick($event, index, link)"
						@mouseenter="link.onHover?.()"
						@focus="link.onHover?.()"
					>
						<component
							:is="link.icon"
							v-if="link.icon"
							class="tab-color hidden sm:block size-5"
							:class="getIconClasses(index)"
						/>
						<span class="tab-color text-nowrap" :class="getLabelClasses(index)">
							{{ link.label }}
						</span>
					</RouterLink>
				</template>

				<template v-else>
					<div
						v-for="(link, index) in filteredLinks"
						v-show="link.shown ?? true"
						:key="link.href"
						ref="tabLinkElements"
						class="navtab-link no-click-animation button-animation z-[1] flex flex-row items-center gap-2 px-4 py-2 hover:cursor-pointer focus:rounded-full"
						:class="getSSRFallbackClasses(index)"
						@click="emit('tabClick', index, link)"
					>
						<component
							:is="link.icon"
							v-if="link.icon"
							class="tab-color size-5"
							:class="getIconClasses(index)"
						/>
						<span class="tab-color text-nowrap" :class="getLabelClasses(index)">
							{{ link.label }}
						</span>
					</div>
				</template>

				<div
					v-if="sliderReady && currentActiveIndex !== -1"
					ref="sliderElement"
					class="pointer-events-none absolute inset-0 z-[2]"
					:class="subpageSelected ? 'bg-button-bg' : 'bg-button-bgSelected'"
					:style="sliderStyle"
					aria-hidden="true"
				>
					<!-- The selected look lives in a copy of the labels inside the clipped highlight, so the
					     real labels never change and the text flips exactly where the highlight covers it. -->
					<div v-if="!subpageSelected" class="absolute inset-0 flex p-1">
						<span
							v-for="link in filteredLinks"
							v-show="link.shown ?? true"
							:key="link.href"
							class="flex flex-row items-center gap-2 px-4 py-2 text-button-textSelected"
						>
							<component
								:is="link.icon"
								v-if="link.icon"
								class="size-5 text-[--color-selected-icon]"
								:class="{ 'hidden sm:block': mode === 'navigation' }"
							/>
							<span class="text-nowrap">{{ link.label }}</span>
						</span>
					</div>
				</div>
			</nav>
		</div>
	</Transition>
</template>

<script setup lang="ts">
import type { Component } from 'vue'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

const route = useRoute()
const router = useRouter()

defineOptions({ inheritAttrs: false })

interface Tab {
	label: string
	href: string
	shown?: boolean
	icon?: Component
	subpages?: string[]
	onHover?: () => void
}

const props = withDefaults(
	defineProps<{
		replace?: boolean
		links: Tab[]
		query?: string
		mode?: 'navigation' | 'local'
		activeIndex?: number
		pageNav?: boolean
		/** Collapses the tabs in and out instead of jumping when filtering leaves a single tab. */
		animateCollapse?: boolean
	}>(),
	{
		mode: 'navigation',
		query: undefined,
		activeIndex: undefined,
		pageNav: false,
		animateCollapse: false,
	},
)

const emit = defineEmits<{
	tabClick: [index: number, tab: Tab]
}>()

// DOM refs
const scrollContainer = ref<HTMLElement | null>(null)
const tabLinkElements = ref<HTMLElement[]>()

const sliderElement = ref<HTMLElement | null>(null)

interface SliderRect {
	left: number
	top: number
	width: number
	height: number
}

const sliderRect = ref<SliderRect>({ left: 0, top: 0, width: 0, height: 0 })

const currentActiveIndex = ref(-1)
const subpageSelected = ref(false)

const sliderReady = ref(false)

const filteredLinks = computed(() => props.links.filter((link) => link.shown ?? true))

// The highlight covers the whole bar and is clipped down to one tab, so each of its edges can move on
// its own without resizing anything.
function clipTo(left: number, top: number, right: number, bottom: number) {
	return `inset(${top}px calc(100% - ${right}px) calc(100% - ${bottom}px) ${left}px round 9999px)`
}

const sliderStyle = computed(() => {
	const { left, top, width, height } = sliderRect.value
	return { clipPath: clipTo(left, top, left + width, top + height) }
})

const isActiveAndNotSubpage = computed(
	() => (index: number) => currentActiveIndex.value === index && !subpageSelected.value,
)

function getSSRFallbackClasses(index: number) {
	if (sliderReady.value) return {}
	if (currentActiveIndex.value !== index) return {}

	return {
		'rounded-full': true,
		'bg-button-bgSelected': !subpageSelected.value,
		'bg-button-bg': subpageSelected.value,
	}
}

// Once the highlight is drawn it carries the selected look itself, so the labels under it stay put.
function selectedWithoutHighlight(index: number) {
	return !sliderReady.value && isActiveAndNotSubpage.value(index)
}

function getIconClasses(index: number) {
	return selectedWithoutHighlight(index) ? 'text-button-textSelected' : 'text-secondary'
}

function getLabelClasses(index: number) {
	return selectedWithoutHighlight(index) ? 'text-button-textSelected' : 'text-secondary'
}

function computeActiveIndex(): { index: number; isSubpage: boolean } {
	if (props.mode === 'local' && props.activeIndex !== undefined) {
		return {
			index: Math.min(props.activeIndex, filteredLinks.value.length - 1),
			isSubpage: false,
		}
	}

	let subpageIndex = -1

	for (let i = filteredLinks.value.length - 1; i >= 0; i--) {
		const link = filteredLinks.value[i]
		const decodedPath = decodeURIComponent(route.path)
		const decodedHref = decodeURIComponent(link.href.split('?')[0])

		if (props.query) {
			const queryValue = route.query[props.query]
			if (queryValue === link.href || (!queryValue && !link.href)) {
				return { index: i, isSubpage: false }
			}
			continue
		}

		if (decodedPath === decodedHref) {
			return { index: i, isSubpage: false }
		}

		const isSubpageMatch =
			(decodedPath.startsWith(decodedHref) &&
				(decodedPath.length === decodedHref.length || decodedPath[decodedHref.length] === '/')) ||
			link.subpages?.some((subpage) => decodedPath.includes(subpage))

		if (isSubpageMatch && subpageIndex === -1) {
			subpageIndex = i
		}
	}

	return { index: subpageIndex, isSubpage: subpageIndex !== -1 }
}

function getTabElement(index: number): HTMLElement | null {
	if (index === -1) return null

	const container = scrollContainer.value as HTMLElement | undefined
	if (!container) return null

	const tabs = container.querySelectorAll('.button-animation')
	const element = tabs[index] as HTMLElement | undefined

	if (!element) return null

	return element
}

function measureTab(index: number): SliderRect | null {
	const el = getTabElement(index)
	if (!el) return null

	return {
		left: el.offsetLeft,
		top: el.offsetTop,
		width: el.offsetWidth,
		height: el.offsetHeight,
	}
}

// Tab boxes as of the last resize, so a click can move the highlight without reading layout.
let tabRects: (SliderRect | null)[] = []

function getSliderRect(): SliderRect | null {
	return tabRects[currentActiveIndex.value] ?? measureTab(currentActiveIndex.value)
}

let sliderAnimation: Animation | undefined

// How long each edge of the highlight takes to move, and how long the trailing edge waits first.
const EDGE_MS = 80
const TRAIL_DELAY_MS = 175

/**
 * Moves the highlight under the active tab.
 *
 * THE PILL MUST SLIDE. Its leading edge moves to the new tab first and its trailing edge follows,
 * so the highlight stretches across and then closes up. Do not replace this with a FLIP animation, a
 * transform scale, a fade, or a jump: scaling squashes the rounded ends and reads as the highlight
 * flipping over. Keep it off layout properties (left, right, width); clip-path keeps the slide
 * without them.
 */
function positionSlider(animate = true) {
	const next = getSliderRect()
	if (!next) {
		return
	}

	const previous = sliderRect.value
	const slider = sliderElement.value
	sliderRect.value = next
	sliderReady.value = true

	const moved =
		previous.left !== next.left ||
		previous.top !== next.top ||
		previous.width !== next.width ||
		previous.height !== next.height
	if (!moved) return

	sliderAnimation?.cancel()
	sliderAnimation = undefined
	if (!animate || !slider || !previous.width || !next.width || !next.height) return

	const from = {
		left: previous.left,
		top: previous.top,
		right: previous.left + previous.width,
		bottom: previous.top + previous.height,
	}
	const to = {
		left: next.left,
		top: next.top,
		right: next.left + next.width,
		bottom: next.top + next.height,
	}
	// The edge facing the direction of travel leads; the other one waits.
	const movingRight = to.left >= from.left
	const movingDown = to.top >= from.top
	const stretched = clipTo(
		movingRight ? from.left : to.left,
		movingDown ? from.top : to.top,
		movingRight ? to.right : from.right,
		movingDown ? to.bottom : from.bottom,
	)
	const duration = TRAIL_DELAY_MS + EDGE_MS
	const easing = 'cubic-bezier(0.4, 0, 0.2, 1)'

	sliderAnimation = slider.animate(
		[
			{ clipPath: clipTo(from.left, from.top, from.right, from.bottom), easing },
			{ clipPath: stretched, offset: EDGE_MS / duration, easing: 'linear' },
			{ clipPath: stretched, offset: TRAIL_DELAY_MS / duration, easing },
			{ clipPath: clipTo(to.left, to.top, to.right, to.bottom) },
		],
		{ duration },
	)
}

// Runs from the ResizeObserver, which also reports once on mount. Layout is already clean there,
// so the first measurement does not force one while the page is still mounting.
function resetSliderPosition() {
	tabRects = filteredLinks.value.map((_link, index) => measureTab(index))
	if (currentActiveIndex.value === -1) {
		return
	}
	positionSlider(false)
}

function setActiveTab(index: number, isSubpage: boolean) {
	const changed = index !== currentActiveIndex.value
	currentActiveIndex.value = index
	subpageSelected.value = isSubpage

	if (index !== -1 && changed) {
		positionSlider()
	}
}

function updateActiveTab() {
	const { index, isSubpage } = computeActiveIndex()
	setActiveTab(index, isSubpage)
}

function linkTarget(link: Tab) {
	if (!props.query) return link.href
	return link.href ? `?${props.query}=${link.href}` : '?'
}

// Starts the pill on the click and navigates one frame later, so the slide is already on screen
// before the next page begins to render. It reacts to the release, not the press: holding the
// mouse down on a tab must not move anything. The route watcher and the failure hook below correct
// the pill if the navigation lands somewhere else.
//
// This runs in the capture phase and prevents the default, which also stops RouterLink from
// navigating on its own. Clicks RouterLink would leave to the browser are left alone.
function onLinkClick(event: MouseEvent, index: number, link: Tab) {
	if (event.defaultPrevented || event.button !== 0) return
	if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return
	event.preventDefault()
	setActiveTab(index, false)

	const target = linkTarget(link)
	requestAnimationFrame(() => {
		// A timeout from inside a frame callback runs after that frame has been painted.
		setTimeout(() => {
			// A navigation that throws (a page module that fails to load) skips the failure hook
			// below, so the pill is put back here.
			void (props.replace ? router.replace(target) : router.push(target)).catch(updateActiveTab)
		})
	})
}

const initialActive = computeActiveIndex()
currentActiveIndex.value = initialActive.index
subpageSelected.value = initialActive.isSubpage

function runCollapseAnimation(el: Element, collapsing: boolean, done: () => void) {
	if (!props.animateCollapse || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
		done()
		return
	}

	const element = el as HTMLElement
	const parentGap = element.parentElement
		? parseFloat(getComputedStyle(element.parentElement).rowGap) || 0
		: 0
	const expanded = { height: `${element.offsetHeight}px`, marginBottom: '0px', opacity: 1 }
	const collapsed = { height: '0px', marginBottom: `-${parentGap}px`, opacity: 0 }

	element.style.overflow = 'hidden'
	const animation = element.animate(collapsing ? [expanded, collapsed] : [collapsed, expanded], {
		duration: 200,
		easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
	})
	animation.onfinish = () => {
		element.style.overflow = ''
		done()
	}
}

function onCollapseEnter(el: Element, done: () => void) {
	runCollapseAnimation(el, false, done)
}

function onCollapseLeave(el: Element, done: () => void) {
	runCollapseAnimation(el, true, done)
}

let resizeObserver: ResizeObserver | undefined

let removeNavigationHook: (() => void) | undefined

// The nav only renders with more than one tab, so it can appear after mount.
function observeScrollContainer() {
	resizeObserver?.disconnect()
	if (scrollContainer.value) {
		resizeObserver?.observe(scrollContainer.value)
	}
}

watch(scrollContainer, observeScrollContainer, { flush: 'post' })

onMounted(() => {
	resizeObserver = new ResizeObserver(resetSliderPosition)
	observeScrollContainer()
	removeNavigationHook = router?.afterEach((_to, _from, failure) => {
		if (failure && props.mode === 'navigation') {
			updateActiveTab()
		}
	})
})

onUnmounted(() => {
	resizeObserver?.disconnect()
	removeNavigationHook?.()
	sliderAnimation?.cancel()
})

watch(
	() => [route.path, route.query],
	() => {
		if (props.mode === 'navigation') {
			updateActiveTab()
		}
	},
)

watch(
	() => props.activeIndex,
	() => {
		if (props.mode === 'local') {
			updateActiveTab()
		}
	},
)

// Consumers often rebuild the links array on every route change, so this only reacts when the
// rendered tabs differ. Size changes are picked up by the ResizeObserver.
watch(
	() => filteredLinks.value.map((link) => `${link.href} ${link.label}`).join('|'),
	() => {
		tabRects = []
		updateActiveTab()
	},
	{ flush: 'post' },
)
</script>

<style scoped>
.tab-color {
	transition:
		color 100ms cubic-bezier(0.4, 0, 0.2, 1),
		transform 0.05s ease-in-out;
}

/* The press effect shrinks the label and icon, not the tab. A tab that shrank under the pointer
   left a band along its edge where the release missed it and the click was lost. Links also
   shrink globally while pressed, which `no-click-animation` on the tab turns off. */
.navtab-link.button-animation:active:not(:disabled) {
	transform: none;
}

.navtab-link:active .tab-color {
	transform: scale(0.95);
}

@media (prefers-reduced-motion) {
	.navtab-link:active .tab-color {
		transform: none;
	}
}
</style>
