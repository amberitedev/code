<script setup lang="ts">
import { FloatingMenu } from '@modrinth/ui'
import { computed, nextTick, onScopeDispose, ref, useId, useTemplateRef, watch } from 'vue'

import { useDownloadAnnouncement } from './download-announcement'
import DownloadManagerBar from './download-manager-bar.vue'
import DownloadManagerPanel from './download-manager-panel.vue'
import { useDownloadBarState } from './use-download-bar-state'
import { useDownloadManager } from './use-download-manager'

const {
	activeJobs,
	attentionJobs,
	completedJobs,
	initialized,
	rate,
	retry,
	cancel,
	togglePause,
	dismiss,
	clearCompleted,
	copyDetails,
} = useDownloadManager()
const jobLists = { activeJobs, attentionJobs, completedJobs, initialized }
const { selectedJob } = useDownloadBarState(jobLists)
const announcement = useDownloadAnnouncement(jobLists)
const shown = ref(false)
const animationsEnabled = ref(false)
const menu = useTemplateRef('menu')
const bar = useTemplateRef('bar')
const panel = useTemplateRef('panel')
const panelId = useId()
const progress = computed(() =>
	activeJobs.value.length
		? activeJobs.value.reduce((total, job) => total + job.overallProgress, 0) /
			activeJobs.value.length
		: 0,
)
const held = computed(
	() => !activeJobs.value.some((job) => job.status === 'running' && !job.paused && !job.canceling),
)
const empty = computed(
	() => !activeJobs.value.length && !attentionJobs.value.length && !completedJobs.value.length,
)
let animationFrame = 0

watch(
	initialized,
	(ready) => {
		if (!ready) return
		animationFrame = requestAnimationFrame(() => {
			animationFrame = requestAnimationFrame(() => {
				animationsEnabled.value = true
			})
		})
	},
	{ flush: 'post' },
)
watch(empty, (isEmpty) => {
	if (isEmpty && shown.value) close()
})
onScopeDispose(() => cancelAnimationFrame(animationFrame))

function onOpen() {
	shown.value = true
	nextTick(() => panel.value?.focus())
}

function close() {
	menu.value?.hide()
	bar.value?.focus()
}
</script>

<template>
	<FloatingMenu
		ref="menu"
		bare
		:arrow="false"
		:distance="4"
		placement="bottom-end"
		panel-class="download-manager-popper"
		:disabled="empty"
		@open="onOpen"
		@close="shown = false"
	>
		<DownloadManagerBar
			ref="bar"
			:selected-job="selectedJob"
			:announcement="announcement"
			:active-count="activeJobs.length"
			:progress="progress"
			:held="held"
			:has-attention="attentionJobs.length > 0"
			:has-tasks="!empty"
			:rate="rate"
			:animated="animationsEnabled"
			:expanded="shown"
			:panel-id="panelId"
			@close="close"
			@click="empty && bar?.jiggle()"
		/>
		<template #popper="{ hide }">
			<DownloadManagerPanel
				:id="panelId"
				ref="panel"
				:active-jobs="activeJobs"
				:attention-jobs="attentionJobs"
				:completed-jobs="completedJobs"
				:rate="rate"
				@retry="retry"
				@cancel="cancel"
				@toggle-pause="togglePause"
				@dismiss="dismiss"
				@clear-completed="clearCompleted"
				@copy-details="copyDetails"
				@open="hide"
				@keydown.esc.stop.prevent="close"
			/>
		</template>
	</FloatingMenu>
</template>

<style>
.download-manager-popper {
	border-radius: var(--radius-panel);
	box-shadow: var(--shadow-floating);
}
</style>
