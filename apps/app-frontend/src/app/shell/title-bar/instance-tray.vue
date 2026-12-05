<template>
	<div
		class="flex items-center gap-0.5 rounded-xl border border-solid border-divider bg-surface-2 p-0.5 text-sm"
	>
		<div v-if="!lead" class="flex h-8 items-center gap-2 px-2.5 font-medium text-secondary">
			<span class="size-2 rounded-full bg-secondary" />
			{{ formatMessage(messages.notPlaying) }}
		</div>
		<template v-else>
			<div
				v-for="key in others"
				:key="key.id"
				class="group flex h-8 items-center rounded-lg hover:bg-surface-3"
			>
				<Button
					type="quiet"
					size="sm"
					interaction="none"
					class="!h-8 gap-2 !px-1"
					:aria-label="formatMessage(messages.show, { name: key.name })"
					@click="chosen = key.id"
				>
					<span class="relative flex">
						<Avatar :src="key.iconUrl" size="24px" no-shadow />
						<span
							class="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-surface-2 group-hover:ring-surface-3"
							:class="key.process ? 'bg-green' : 'bg-red'"
						/>
					</span>
					<span class="hidden max-w-48 truncate font-semibold text-contrast group-hover:inline">
						{{ key.name }}
					</span>
					<span v-if="key.playtime" class="hidden font-medium text-secondary group-hover:inline">
						{{ key.playtime }}
					</span>
					<span v-else class="hidden items-center gap-1 font-semibold text-red group-hover:flex">
						<TriangleAlertIcon class="size-4" />
						{{ formatMessage(messages.crashed) }}
					</span>
				</Button>
				<div class="hidden pr-0.5 group-hover:flex">
					<IconButton
						v-if="key.process"
						v-tooltip="formatMessage(messages.stopInstance)"
						type="quiet"
						color="red"
						interaction="filled"
						size="xs"
						class="!text-primary"
						:label="formatMessage(messages.stopInstance)"
						@click="stop(key)"
					>
						<StopCircleIcon />
					</IconButton>
					<IconButton
						v-else
						v-tooltip="formatMessage(messages.dismiss)"
						type="quiet"
						size="xs"
						:label="formatMessage(messages.dismiss)"
						@click="dismiss(key)"
					>
						<XIcon />
					</IconButton>
				</div>
			</div>
			<div class="flex h-8 items-center gap-2 rounded-lg bg-surface-3 pl-1 pr-0.5">
				<span class="relative flex">
					<Avatar :src="lead.iconUrl" size="24px" no-shadow />
					<span
						v-if="lead.process"
						class="absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full bg-green ring-2 ring-surface-3"
					/>
				</span>
				<router-link
					v-tooltip="formatMessage(messages.viewInstance)"
					:to="`/instance/${encodeURIComponent(lead.instanceId)}`"
					class="max-w-48 truncate font-semibold text-contrast hover:underline"
				>
					{{ lead.name }}
				</router-link>
				<span v-if="lead.playtime" class="font-medium tabular-nums text-secondary">
					{{ lead.playtime }}
				</span>
				<span v-else class="flex items-center gap-1 font-semibold text-red">
					<TriangleAlertIcon class="size-4" />
					{{ formatMessage(messages.crashed) }}
				</span>
				<div class="flex items-center">
					<IconButton
						v-tooltip="formatMessage(messages.viewLogs)"
						type="quiet"
						size="xs"
						:label="formatMessage(messages.viewLogs)"
						@click="router.push(`/instance/${encodeURIComponent(lead.instanceId)}/logs`)"
					>
						<TerminalSquareIcon />
					</IconButton>
					<IconButton
						v-if="lead.process"
						v-tooltip="formatMessage(messages.stopInstance)"
						type="quiet"
						color="red"
						interaction="filled"
						size="xs"
						class="!text-primary"
						:label="formatMessage(messages.stopInstance)"
						@click="stop(lead)"
					>
						<StopCircleIcon />
					</IconButton>
					<IconButton
						v-else
						v-tooltip="formatMessage(messages.dismiss)"
						type="quiet"
						size="xs"
						:label="formatMessage(messages.dismiss)"
						@click="dismiss(lead)"
					>
						<XIcon />
					</IconButton>
				</div>
			</div>
		</template>
	</div>
</template>

<script setup lang="ts">
import { StopCircleIcon, TerminalSquareIcon, TriangleAlertIcon, XIcon } from '@modrinth/assets'
import {
	Avatar,
	Button,
	defineMessages,
	IconButton,
	injectNotificationManager,
	useVIntl,
} from '@modrinth/ui'
import { useQuery } from '@tanstack/vue-query'
import { computed, onScopeDispose, ref } from 'vue'
import { useRouter } from 'vue-router'

import { useRunningProcesses } from '@/components/ui/library/running-processes'
import { useAppEvent } from '@/composables/use-app-event'
import { trackEvent } from '@/helpers/analytics'
import { getInstanceIconUrl } from '@/helpers/instance'
import { kill as killProcess } from '@/helpers/process'
import { instanceListQueryOptions } from '@/pages/instance/query-options'

import { type Crash, nextCrashes, playtime, type TrayKey, trayKeys } from './instance-tray'

const { handleError } = injectNotificationManager()
const { formatMessage } = useVIntl()
const router = useRouter()

const messages = defineMessages({
	notPlaying: { id: 'app.action-bar.not-playing', defaultMessage: 'Not playing' },
	viewInstance: { id: 'app.action-bar.view-instance', defaultMessage: 'View instance' },
	viewLogs: { id: 'app.action-bar.view-logs', defaultMessage: 'View logs' },
	stopInstance: { id: 'app.action-bar.stop-instance', defaultMessage: 'Stop instance' },
	show: { id: 'app.action-bar.show-instance', defaultMessage: 'Show {name}' },
	crashed: { id: 'app.action-bar.crashed', defaultMessage: 'Crashed' },
	dismiss: { id: 'app.action-bar.dismiss-crash', defaultMessage: 'Dismiss' },
	minutes: { id: 'app.action-bar.playtime-minutes', defaultMessage: '{minutes}m' },
	hours: { id: 'app.action-bar.playtime-hours', defaultMessage: '{hours}h {minutes}m' },
})

const processes = useRunningProcesses()
const instances = useQuery(instanceListQueryOptions())
const crashes = ref<Crash[]>([])
const chosen = ref<string | null>(null)

useAppEvent('process', (event) => {
	crashes.value = nextCrashes(crashes.value, event, Date.now())
	if (event.event === 'launched') chosen.value = null
})

// Playtime shows whole minutes, so a minute tick is enough.
const now = ref(Date.now())
const tick = setInterval(() => (now.value = Date.now()), 60_000)
onScopeDispose(() => clearInterval(tick))

const keys = computed(() => {
	const byId = new Map((instances.data.value ?? []).map((instance) => [instance.id, instance]))
	return trayKeys(processes.data.value ?? [], crashes.value, chosen.value).flatMap((key) => {
		const instance = byId.get(key.instanceId)
		if (!key.process && !instance) return []
		const time = key.process ? playtime(key.process.start_time, now.value) : null
		return {
			...key,
			instance,
			name: instance?.name ?? key.process?.instance_name ?? key.instanceId,
			iconUrl: getInstanceIconUrl(instance?.icon_path),
			playtime: !time
				? null
				: formatMessage(time.hours > 0 ? messages.hours : messages.minutes, time),
		}
	})
})
const lead = computed(() => keys.value[0])
// Icon keys sit left of the lead, the next newest closest to it.
const others = computed(() => keys.value.slice(1).reverse())

type Key = (typeof keys.value)[number]

async function stop(key: Key) {
	if (!key.process) return
	await killProcess(key.process.uuid).catch(handleError)
	trackEvent('InstanceStop', {
		loader: key.instance?.loader,
		game_version: key.instance?.game_version,
		source: 'AppBar',
	})
}

function dismiss(key: TrayKey) {
	crashes.value = crashes.value.filter((crash) => crash.instanceId !== key.instanceId)
}
</script>
