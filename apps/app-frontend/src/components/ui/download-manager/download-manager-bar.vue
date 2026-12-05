<script setup lang="ts">
import { ArrowDownIcon, CheckIcon, DownloadIcon, PauseIcon } from '@modrinth/assets'
import { defineMessages, useFormatNumber, useVIntl } from '@modrinth/ui'
import {
	refDebounced,
	useElementHover,
	usePreferredReducedMotion,
	useResizeObserver,
	useWindowSize,
} from '@vueuse/core'
import { Motion } from 'motion-v'
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'

import type { DownloadAnnouncement } from './download-announcement'
import type { DownloadManagerJob } from './use-download-manager'

const props = defineProps<{
	selectedJob: DownloadManagerJob | null
	announcement: DownloadAnnouncement | null
	activeCount: number
	progress: number
	/** No active task is moving: everything is paused, canceling or queued. */
	held: boolean
	hasAttention: boolean
	hasTasks: boolean
	rate: string
	animated: boolean
	expanded: boolean
	panelId: string
}>()
defineEmits<{ close: [] }>()

const messages = defineMessages({
	title: { id: 'app.download-manager.title', defaultMessage: 'Tasks' },
	show: { id: 'app.download-manager.show-tasks', defaultMessage: 'Show tasks' },
	hide: { id: 'app.download-manager.hide-tasks', defaultMessage: 'Hide tasks' },
	attention: { id: 'app.download-manager.attention', defaultMessage: 'Needs attention' },
	tasks: {
		id: 'app.download-manager.task-count',
		defaultMessage: '{count, plural, one {# task} other {# tasks}}',
	},
	paused: { id: 'app.download-manager.paused', defaultMessage: 'Paused' },
	failed: { id: 'app.download-manager.failed', defaultMessage: 'Failed' },
	interrupted: { id: 'app.download-manager.interrupted', defaultMessage: 'Interrupted' },
})

const { formatMessage } = useVIntl()
const formatNumber = useFormatNumber()
const reducedMotion = usePreferredReducedMotion()
const { width: windowWidth } = useWindowSize()
const trigger = useTemplateRef('trigger')
const summary = useTemplateRef('summary')
const slot = useTemplateRef('slot')
const hovered = useElementHover(trigger)
const animate = computed(() => props.animated && reducedMotion.value !== 'reduce')

const peekJob = computed(() => props.announcement?.job ?? props.selectedJob)
const finished = computed(() => props.announcement?.kind === 'finished')
const peeking = computed(
	() => !!peekJob.value && (hovered.value || props.expanded || !!props.announcement),
)
const showRing = computed(() => props.activeCount > 0 && !peeking.value)
const percent = computed(() => Math.round(Math.max(0, Math.min(1, props.progress)) * 100))
const dot = computed(() => (finished.value ? 'bg-green' : props.hasAttention ? 'bg-red' : null))

const lastRate = ref('')
const rateAvailable = refDebounced(
	computed(() => !!props.rate),
	500,
)
watch(
	() => props.rate,
	(rate) => {
		if (rate) lastRate.value = rate
	},
	{ immediate: true },
)

const title = computed(() =>
	!props.announcement && props.activeCount > 1
		? formatMessage(messages.tasks, { count: props.activeCount })
		: (peekJob.value?.title ?? ''),
)
const aux = computed(() => {
	const job = peekJob.value
	if (job?.status === 'failed') return formatMessage(messages.failed)
	if (job?.status === 'interrupted') return formatMessage(messages.interrupted)
	if (finished.value || !props.activeCount) return ''
	if (props.held) return job?.paused ? formatMessage(messages.paused) : ''
	return rateAvailable.value ? lastRate.value : ''
})

const summaryWidth = ref(0)
const slotWidth = ref(32)
useResizeObserver([summary, slot], () => {
	summaryWidth.value = Math.ceil(summary.value?.getBoundingClientRect().width ?? 0)
	slotWidth.value = Math.ceil(slot.value?.getBoundingClientRect().width ?? 32)
})
const width = computed(() =>
	peeking.value
		? Math.min(
				slotWidth.value + summaryWidth.value,
				Math.max(slotWidth.value, windowWidth.value * 0.4),
			)
		: slotWidth.value,
)
const resizeTransition = computed(() =>
	animate.value ? { type: 'spring' as const, stiffness: 260, damping: 32 } : { duration: 0 },
)

const jiggling = ref(false)
async function jiggle() {
	if (!animate.value) return
	jiggling.value = false
	await nextTick()
	jiggling.value = true
}

defineExpose({ focus: () => trigger.value?.focus(), jiggle })
</script>

<template>
	<Motion
		as="div"
		class="relative flex h-8 shrink-0 text-sm font-medium leading-5"
		:class="{ 'download-bar-static': !animate }"
		:initial="false"
		:animate="{ width }"
		:transition="resizeTransition"
	>
		<button
			ref="trigger"
			v-tooltip="peekJob ? null : formatMessage(messages.title)"
			type="button"
			class="relative isolate flex size-full min-w-0 items-center justify-end overflow-hidden rounded-lg border-0 p-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-shadow"
			:class="[
				expanded ? 'bg-surface-5' : peeking ? 'bg-surface-4' : 'bg-transparent hover:bg-surface-4',
				hasTasks || expanded ? 'text-primary' : 'text-secondary',
			]"
			:aria-label="
				[
					formatMessage(expanded ? messages.hide : messages.show),
					hasAttention && formatMessage(messages.attention),
				]
					.filter(Boolean)
					.join(', ')
			"
			:aria-expanded="expanded"
			:aria-controls="expanded ? panelId : undefined"
			aria-haspopup="dialog"
			@keydown.esc.stop.prevent="$emit('close')"
		>
			<Motion
				as="span"
				class="pointer-events-none absolute inset-0 -z-10 origin-left bg-contrast"
				:initial="false"
				:animate="{
					scaleX: finished ? 1 : percent / 100,
					opacity: peeking ? (held ? 0.06 : 0.12) : 0,
				}"
				:transition="{ duration: animate ? 0.3 : 0, ease: 'easeOut' }"
				aria-hidden="true"
			/>
			<span
				ref="summary"
				class="absolute inset-y-0 right-8 flex w-max items-center gap-2 whitespace-nowrap pl-3 transition-opacity duration-150 motion-reduce:transition-none"
				:class="peeking ? 'opacity-100' : 'opacity-0'"
				:aria-hidden="!peeking"
			>
				<span class="relative flex min-w-0 max-w-48">
					<Transition name="download-bar-title" :css="animate">
						<span :key="title" class="block truncate text-contrast">{{ title }}</span>
					</Transition>
				</span>
				<span v-if="aux" class="shrink-0 tabular-nums">{{ aux }}</span>
			</span>
			<span ref="slot" class="relative grid size-8 shrink-0 place-items-center">
				<Transition name="download-bar-icon" :css="animate">
					<span
						v-if="showRing"
						key="ring"
						class="col-start-1 row-start-1 grid size-6 place-items-center"
						:class="held ? 'text-secondary' : 'text-contrast'"
						aria-hidden="true"
					>
						<svg
							class="col-start-1 row-start-1 size-6 -rotate-90"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2.4"
							stroke-linecap="round"
						>
							<circle cx="12" cy="12" r="9.5" stroke-opacity="0.18" />
							<circle
								class="download-bar-arc"
								cx="12"
								cy="12"
								r="9.5"
								pathLength="100"
								:stroke-dasharray="`${percent} 100`"
								:stroke-opacity="percent ? 1 : 0"
							/>
						</svg>
						<span
							v-if="activeCount > 1"
							class="col-start-1 row-start-1 text-xs font-bold leading-none tabular-nums"
						>
							{{ formatNumber(activeCount) }}
						</span>
						<PauseIcon
							v-else-if="selectedJob?.paused"
							class="col-start-1 row-start-1 size-2.5"
							stroke-width="3.2"
						/>
						<ArrowDownIcon v-else class="col-start-1 row-start-1 size-3" stroke-width="3" />
					</span>
					<CheckIcon
						v-else-if="finished"
						key="finished"
						class="col-start-1 row-start-1 size-4 text-contrast"
						aria-hidden="true"
					/>
					<DownloadIcon
						v-else
						key="idle"
						class="col-start-1 row-start-1 size-4"
						:class="{ 'download-bar-jiggle': jiggling }"
						aria-hidden="true"
						@animationend="jiggling = false"
					/>
				</Transition>
				<span
					v-if="dot"
					class="absolute right-1 top-1 size-1.5 rounded-full ring-2"
					:class="[
						dot,
						expanded ? 'ring-surface-5' : peeking || hovered ? 'ring-surface-4' : 'ring-bg-chrome',
					]"
					aria-hidden="true"
				/>
			</span>
		</button>
	</Motion>
</template>

<style scoped>
.download-bar-arc {
	transition: stroke-dasharray 400ms ease-out;
}

.download-bar-title-enter-active,
.download-bar-title-leave-active,
.download-bar-icon-enter-active,
.download-bar-icon-leave-active {
	transition:
		transform 200ms ease-out,
		opacity 160ms ease-out;
}

.download-bar-title-leave-active {
	position: absolute;
	inset: 0;
}

.download-bar-title-enter-from {
	transform: translateY(6px);
	opacity: 0;
}

.download-bar-title-leave-to {
	transform: translateY(-6px);
	opacity: 0;
}

.download-bar-icon-enter-from,
.download-bar-icon-leave-to {
	transform: scale(0.55);
	opacity: 0;
}

/* Clicking with no tasks jiggles instead of opening an empty panel. */
.download-bar-jiggle {
	animation: download-bar-jiggle 360ms ease-out;
}

@keyframes download-bar-jiggle {
	20% {
		transform: rotate(-12deg);
	}

	45% {
		transform: rotate(9deg);
	}

	70% {
		transform: rotate(-4deg);
	}
}

.download-bar-static .download-bar-arc {
	transition: none;
}

@media (prefers-reduced-motion: reduce) {
	.download-bar-arc {
		transition: none;
	}

	.download-bar-jiggle {
		animation: none;
	}
}
</style>
