<script setup lang="ts">
import {
	BoxIcon,
	CheckIcon,
	DownloadIcon,
	MinecraftServerIcon,
	PauseIcon,
	PlayIcon,
	TextSearchIcon,
	UpdatedIcon,
	UploadIcon,
	XIcon,
} from '@modrinth/assets'
import {
	Avatar,
	Button,
	commonMessages,
	defineMessages,
	IconButton,
	ProgressBar,
	truncatedTooltip,
	useGeneratedIconSrc,
	useRelativeTime,
	useServerIcon,
	useVIntl,
} from '@modrinth/ui'
import { computed, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'

import type { DownloadManagerJob } from './use-download-manager'

const props = defineProps<{ job: DownloadManagerJob }>()
const emit = defineEmits<{
	retry: [id: string]
	cancel: [id: string]
	togglePause: [id: string]
	dismiss: [id: string]
	copyDetails: [id: string]
	open: []
}>()

const { config: serverIconConfig, image: serverIconImage } = useServerIcon(
	() => props.job.serverId ?? '',
)
const serverIconGeneratedSrc = useGeneratedIconSrc(serverIconConfig)
const serverIcon = computed(() => serverIconGeneratedSrc.value ?? serverIconImage.value)
const displayIcon = computed(() =>
	props.job.serverId ? (serverIcon.value ?? MinecraftServerIcon) : props.job.iconUrl,
)
const fallbackIcon = computed(() =>
	props.job.kind === 'shared-instance-publish'
		? UploadIcon
		: props.job.kind === 'external-file' || props.job.kind === 'debug-export'
			? DownloadIcon
			: BoxIcon,
)

const router = useRouter()
const { formatMessage } = useVIntl()
const formatRelativeTime = useRelativeTime({ style: 'narrow', numeric: 'always' })
const titleRef = useTemplateRef('title')
const textRef = useTemplateRef('text')
const messages = defineMessages({
	pause: { id: 'app.download-manager.pause', defaultMessage: 'Pause installation' },
	resume: { id: 'app.download-manager.resume', defaultMessage: 'Resume installation' },
	retry: { id: 'app.action-bar.install.retry', defaultMessage: 'Retry' },
	inspectDetails: {
		id: 'app.action-bar.install.inspect-details',
		defaultMessage: 'Inspect details',
	},
	copied: { id: 'app.action-bar.install.copied-details', defaultMessage: 'Copied' },
	dismiss: { id: 'app.action-bar.install.dismiss', defaultMessage: 'Dismiss' },
	cancel: { id: 'app.download-manager.cancel', defaultMessage: 'Cancel installation' },
	remove: { id: 'app.download-manager.remove', defaultMessage: 'Remove from history' },
	open: { id: 'app.download-manager.open', defaultMessage: 'Open' },
	openInstance: { id: 'app.action-bar.install.open-instance', defaultMessage: 'Open instance' },
	failed: { id: 'app.download-manager.failed', defaultMessage: 'Failed' },
	interrupted: { id: 'app.download-manager.interrupted', defaultMessage: 'Interrupted' },
	eta: {
		id: 'app.download-manager.eta',
		defaultMessage: 'Estimated time remaining for this download',
	},
})

/** Recent is a row in the Recent card; the rest are cards, and only a running card has a bar. */
const layout = computed(() => {
	const { status, canceling } = props.job
	if (status === 'failed' || status === 'interrupted') return 'attention'
	if (status === 'succeeded' || status === 'canceled') return 'recent'
	return status === 'queued' || canceling ? 'line' : 'running'
})
const subtitle = computed(() => {
	if (layout.value === 'line') return props.job.text
	return props.job.taskType && props.job.taskType !== props.job.text ? props.job.taskType : ''
})
const cancelLabel = computed(() =>
	formatMessage(
		props.job.kind === 'external-file' || props.job.kind === 'debug-export'
			? commonMessages.cancelButton
			: messages.cancel,
	),
)
const instanceLink = computed(() =>
	props.job.status === 'succeeded' && props.job.instanceId
		? `/instance/${encodeURIComponent(props.job.instanceId)}`
		: undefined,
)

function open() {
	if (!instanceLink.value) return
	void router.push(instanceLink.value)
	emit('open')
}
</script>

<template>
	<div
		v-if="layout === 'recent'"
		class="flex items-center gap-2.5 py-1.5 pl-2"
		:aria-busy="job.busy || undefined"
	>
		<Avatar v-if="displayIcon" :src="displayIcon" size="28px" no-shadow class="!rounded-lg" />
		<div v-else class="flex size-7 shrink-0 items-center justify-center rounded-lg bg-button-bg">
			<component :is="fallbackIcon" class="size-4 text-secondary" aria-hidden="true" />
		</div>
		<div class="flex min-w-0 flex-1 flex-col">
			<span
				ref="title"
				v-tooltip="truncatedTooltip(titleRef, job.title)"
				class="truncate text-sm font-semibold leading-5 text-contrast"
			>
				{{ job.title }}
			</span>
			<span class="truncate text-xs leading-4 text-secondary">
				{{ job.text }}
				<template v-if="job.finishedAt">
					·
					<time :datetime="job.finishedAt">{{ formatRelativeTime(job.finishedAt) }}</time>
				</template>
			</span>
		</div>
		<Button
			v-if="instanceLink"
			v-tooltip="`${formatMessage(messages.openInstance)}: ${job.title}`"
			size="xs"
			@click="open"
		>
			{{ formatMessage(messages.open) }}
		</Button>
		<IconButton
			v-if="job.canCopyDetails"
			v-tooltip="formatMessage(job.copied ? messages.copied : messages.inspectDetails)"
			:label="formatMessage(job.copied ? messages.copied : messages.inspectDetails)"
			type="quiet"
			size="xs"
			:disabled="job.busy"
			@click="$emit('copyDetails', job.id)"
		>
			<CheckIcon v-if="job.copied" />
			<TextSearchIcon v-else />
		</IconButton>
		<IconButton
			v-tooltip="formatMessage(messages.remove)"
			:label="formatMessage(messages.remove)"
			type="quiet"
			size="xs"
			:disabled="job.busy"
			@click="$emit('dismiss', job.id)"
		>
			<XIcon />
		</IconButton>
	</div>

	<div
		v-else
		class="card-shadow flex flex-col gap-3 rounded-xl bg-surface-4 p-3"
		:aria-busy="job.busy || undefined"
	>
		<div class="flex items-center gap-2" :class="{ 'opacity-50': job.canceling }">
			<Avatar v-if="displayIcon" :src="displayIcon" size="36px" no-shadow class="!rounded-xl" />
			<div v-else class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-button-bg">
				<component :is="fallbackIcon" class="size-5 text-secondary" aria-hidden="true" />
			</div>
			<div class="flex min-w-0 flex-1 flex-col gap-0.5">
				<span
					ref="title"
					v-tooltip="truncatedTooltip(titleRef, job.title)"
					class="truncate text-sm font-semibold leading-5 text-contrast"
				>
					{{ job.title }}
				</span>
				<span
					v-if="layout === 'attention'"
					class="flex min-w-0 items-center gap-1.5 text-xs leading-4 text-secondary"
				>
					<span class="size-1.5 shrink-0 rounded-full bg-red" aria-hidden="true" />
					<span class="shrink-0 font-semibold text-contrast">
						{{ formatMessage(job.status === 'failed' ? messages.failed : messages.interrupted) }}
					</span>
					<span ref="text" v-tooltip="truncatedTooltip(textRef, job.text)" class="truncate">
						{{ job.text }}
					</span>
				</span>
				<span v-else-if="subtitle" class="truncate text-xs leading-4 text-secondary">
					{{ subtitle }}
				</span>
			</div>
			<div class="flex shrink-0 items-center gap-1.5">
				<IconButton
					v-if="job.canPause"
					v-tooltip="formatMessage(job.paused ? messages.resume : messages.pause)"
					:label="formatMessage(job.paused ? messages.resume : messages.pause)"
					size="xs"
					:disabled="job.busy"
					@click="$emit('togglePause', job.id)"
				>
					<PlayIcon v-if="job.paused" />
					<PauseIcon v-else />
				</IconButton>
				<IconButton
					v-if="job.canCancel || job.canceling"
					v-tooltip="cancelLabel"
					:label="cancelLabel"
					size="xs"
					:disabled="job.busy || job.canceling"
					@click="$emit('cancel', job.id)"
				>
					<XIcon />
				</IconButton>
				<IconButton
					v-if="layout === 'attention'"
					v-tooltip="formatMessage(messages.dismiss)"
					:label="formatMessage(messages.dismiss)"
					type="quiet"
					size="xs"
					:disabled="job.busy"
					@click="$emit('dismiss', job.id)"
				>
					<XIcon />
				</IconButton>
			</div>
		</div>

		<div v-if="layout === 'running'" class="flex flex-col gap-2">
			<ProgressBar
				:progress="job.progress"
				:gradient-border="false"
				:label="`${job.title}: ${job.text}`"
				full-width
				class="download-manager-progress"
				:class="{ 'download-manager-progress--held': job.paused }"
			/>
			<div
				class="flex items-center justify-between gap-2 text-xs font-medium leading-4 text-primary tabular-nums"
			>
				<span class="truncate">{{ job.text }}</span>
				<span class="flex shrink-0 items-center gap-1">
					<span>{{ job.progressLabel }}</span>
					<template v-if="job.eta">
						<span v-if="job.progressLabel">·</span>
						<span v-tooltip="formatMessage(messages.eta)">{{ job.eta }}</span>
					</template>
				</span>
			</div>
		</div>

		<div
			v-if="job.canRetry || job.canCopyDetails"
			class="-mt-1 flex flex-wrap items-center gap-1.5 pl-11"
		>
			<Button v-if="job.canRetry" size="xs" :disabled="job.busy" @click="$emit('retry', job.id)">
				<UpdatedIcon />
				{{ formatMessage(messages.retry) }}
			</Button>
			<Button
				v-if="job.canCopyDetails"
				type="quiet"
				size="xs"
				:disabled="job.busy"
				@click="$emit('copyDetails', job.id)"
			>
				<CheckIcon v-if="job.copied" />
				<TextSearchIcon v-else />
				{{ formatMessage(job.copied ? messages.copied : messages.inspectDetails) }}
			</Button>
		</div>
	</div>
</template>

<style scoped>
/* ProgressBar only comes in accent colours; the manager's progress is neutral. */
.download-manager-progress :deep(> div:first-child:not([role='progressbar'])) {
	display: none;
}

.download-manager-progress :deep([role='progressbar']) {
	height: 0.375rem;
	background: var(--surface-2);
}

.download-manager-progress :deep(.progress-bar) {
	background: color-mix(in srgb, var(--color-contrast) 62%, transparent);
}

.download-manager-progress--held :deep(.progress-bar) {
	background: color-mix(in srgb, var(--color-contrast) 26%, transparent);
}
</style>
