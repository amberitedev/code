<script setup lang="ts">
import {
	Button,
	commonMessages,
	defineMessages,
	useFormatNumber,
	useScrollIndicator,
	useVIntl,
} from '@modrinth/ui'
import { useResizeObserver } from '@vueuse/core'
import { computed, useTemplateRef } from 'vue'

import DownloadManagerJobRow from './download-manager-job.vue'
import type { DownloadManagerJob } from './use-download-manager'

const props = defineProps<{
	activeJobs: DownloadManagerJob[]
	attentionJobs: DownloadManagerJob[]
	completedJobs: DownloadManagerJob[]
	rate: string
}>()
defineEmits<{
	retry: [id: string]
	cancel: [id: string]
	togglePause: [id: string]
	dismiss: [id: string]
	copyDetails: [id: string]
	clearCompleted: []
	open: []
}>()

const { formatMessage } = useVIntl()
const formatNumber = useFormatNumber()
const messages = defineMessages({
	tasks: { id: 'app.download-manager.tasks', defaultMessage: 'Tasks' },
	active: { id: 'app.download-manager.active-count', defaultMessage: '{count} active' },
	recent: { id: 'app.download-manager.recent', defaultMessage: 'Recent' },
	clearCompleted: {
		id: 'app.download-manager.clear-completed',
		defaultMessage: 'Clear all completed tasks',
	},
})
const panel = useTemplateRef('panel')
const scrollContainer = useTemplateRef<HTMLElement>('scroll-container')
const scrollContent = useTemplateRef<HTMLElement>('scroll-content')
const { showTopFade, showBottomFade, checkScrollState } = useScrollIndicator(scrollContainer)
useResizeObserver(scrollContent, checkScrollState)
const summary = computed(() =>
	[
		props.activeJobs.length &&
			formatMessage(messages.active, { count: formatNumber(props.activeJobs.length) }),
		props.rate,
	]
		.filter(Boolean)
		.join(' · '),
)

defineExpose({ focus: () => panel.value?.focus() })
</script>

<template>
	<div
		ref="panel"
		role="dialog"
		:aria-label="formatMessage(messages.tasks)"
		tabindex="-1"
		class="flex w-[360px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden bg-surface-3 ring-1 ring-inset ring-surface-5 outline-none"
	>
		<div
			class="flex h-12 shrink-0 items-center gap-2 border-0 border-b border-solid border-divider-dark px-4"
		>
			<span class="text-base font-semibold leading-6 text-contrast">
				{{ formatMessage(messages.tasks) }}
			</span>
			<span v-if="summary" class="text-xs font-medium leading-4 text-secondary tabular-nums">
				{{ summary }}
			</span>
		</div>
		<div class="relative min-h-0 bg-surface-2">
			<div
				class="pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-gradient-to-b from-surface-2 to-transparent transition-opacity duration-200 motion-reduce:transition-none"
				:class="showTopFade ? 'opacity-100' : 'opacity-0'"
				aria-hidden="true"
			/>
			<div
				ref="scroll-container"
				class="min-h-0 overflow-y-auto overscroll-contain"
				:style="{
					maxHeight: `min(32rem, max(0px, calc(100dvh - 8rem)))`,
				}"
			>
				<div ref="scroll-content" class="flex flex-col gap-2.5 p-3">
					<DownloadManagerJobRow
						v-for="job in [...attentionJobs, ...activeJobs]"
						:key="job.id"
						:job="job"
						@retry="$emit('retry', $event)"
						@cancel="$emit('cancel', $event)"
						@toggle-pause="$emit('togglePause', $event)"
						@dismiss="$emit('dismiss', $event)"
						@copy-details="$emit('copyDetails', $event)"
					/>
					<section
						v-if="completedJobs.length"
						class="card-shadow flex flex-col rounded-xl bg-surface-4 p-1.5"
					>
						<div class="flex items-center justify-between pl-2">
							<h3 class="m-0 text-sm font-semibold leading-5 text-contrast">
								{{ formatMessage(messages.recent) }}
							</h3>
							<Button
								v-tooltip="formatMessage(messages.clearCompleted)"
								type="quiet"
								size="xs"
								interaction="none"
								class="!text-secondary enabled:hover:!text-contrast"
								:disabled="completedJobs.some((job) => job.busy)"
								@click="$emit('clearCompleted')"
							>
								{{ formatMessage(commonMessages.clearButton) }}
							</Button>
						</div>
						<DownloadManagerJobRow
							v-for="job in completedJobs"
							:key="job.id"
							:job="job"
							@dismiss="$emit('dismiss', $event)"
							@copy-details="$emit('copyDetails', $event)"
							@open="$emit('open')"
						/>
					</section>
				</div>
			</div>
			<div
				class="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-6 bg-gradient-to-t from-surface-2 to-transparent transition-opacity duration-200 motion-reduce:transition-none"
				:class="showBottomFade ? 'opacity-100' : 'opacity-0'"
				aria-hidden="true"
			/>
		</div>
	</div>
</template>
