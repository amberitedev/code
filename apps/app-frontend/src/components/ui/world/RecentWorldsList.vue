<script setup lang="ts">
import {
	Accordion,
	defineMessages,
	GAME_MODES,
	type GameVersion,
	injectNotificationManager,
	useVIntl,
} from '@modrinth/ui'
import { autoToHTML } from '@sfirew/minecraft-motd-parser'
import { queryOptions, useQueries, useQuery, useQueryClient } from '@tanstack/vue-query'
import { useResizeObserver } from '@vueuse/core'
import type { Dayjs } from 'dayjs'
import dayjs from 'dayjs'
import { computed, onUnmounted, ref, watch } from 'vue'

import { useRunningProcesses } from '@/components/ui/library/running-processes'
import InstanceItem from '@/components/ui/world/InstanceItem.vue'
import {
	instanceProtocolQueryOptions,
	recentWorldsKey,
	recentWorldsQueryOptions,
} from '@/components/ui/world/queries'
import WorldItem from '@/components/ui/world/WorldItem.vue'
import { useAppEvent } from '@/composables/use-app-event'
import { useAppSettings } from '@/composables/use-app-settings.ts'
import { handleSevereError } from '@/composables/use-error.js'
import { serverStatusQueryOptions } from '@/features/servers/queries'
import { trackEvent } from '@/helpers/analytics'
import { kill, run } from '@/helpers/instance'
import { traceStartupStep } from '@/helpers/startup-debug'
import { get_game_versions } from '@/helpers/tags'
import type { GameInstance } from '@/helpers/types'
import {
	getWorldIdentifier,
	hasServerQuickPlaySupport,
	hasWorldQuickPlaySupport,
	type ProtocolVersion,
	type ServerData,
	type ServerStatus,
	start_join_server,
	start_join_singleplayer_world,
	type WorldWithInstance,
} from '@/helpers/worlds.ts'

const { handleError } = injectNotificationManager()
const { formatMessage } = useVIntl()
const messages = defineMessages({
	jumpIn: { id: 'app.home.jump-back-in.title', defaultMessage: 'Jump in' },
	resize: { id: 'app.home.jump-back-in.resize', defaultMessage: 'Drag to resize' },
})

const props = defineProps<{
	recentInstances: GameInstance[]
}>()

const appSettings = useAppSettings()

const queryClient = useQueryClient()
const locallyPlayedInstances = ref<Record<string, Dayjs>>({})
const gameVersionsQuery = useQuery({
	queryKey: ['tags', 'game-versions'],
	networkMode: 'always',
	queryFn: (): Promise<GameVersion[]> =>
		traceStartupStep('Load jump-in game versions', () => get_game_versions()),
	staleTime: Infinity,
})
const gameVersions = computed(() => gameVersionsQuery.data.value ?? [])

const MAX_JUMP_BACK_IN = 5
const MAX_NEW_INSTANCES = 3
const ROW_DRAG_DISTANCE = 92
const STORAGE_KEY = 'modrinth-jump-back-in-count'
const SHOWN_COUNT_STORAGE_KEY = 'amberite-jump-in-shown-count'

const itemsGrid = ref<HTMLElement>()
const columnCount = ref(1)
useResizeObserver(itemsGrid, () => {
	if (!itemsGrid.value) return
	columnCount.value = getComputedStyle(itemsGrid.value).gridTemplateColumns.split(' ').length
})

const storedVisibleCount = Number.parseInt(localStorage.getItem(STORAGE_KEY) ?? '', 10)
const visibleItemLimit = ref(
	Number.isFinite(storedVisibleCount)
		? Math.max(1, Math.min(storedVisibleCount, MAX_JUMP_BACK_IN))
		: MAX_JUMP_BACK_IN,
)
const maxVisibleItems = computed(() => Math.min(jumpBackInItems.value.length, MAX_JUMP_BACK_IN))
const minVisibleItems = computed(() => Math.min(columnCount.value, maxVisibleItems.value))
const visibleItemCount = computed(() =>
	Math.max(minVisibleItems.value, Math.min(visibleItemLimit.value, maxVisibleItems.value)),
)
const visibleJumpBackInItems = computed(() =>
	jumpBackInItems.value.slice(0, visibleItemCount.value),
)
const canResize = computed(() => maxVisibleItems.value > minVisibleItems.value)
const resizing = ref(false)
const showOverdrag = ref(false)

function setVisibleItemLimit(count: number) {
	const clamped = Math.max(minVisibleItems.value, Math.min(count, maxVisibleItems.value))
	if (clamped >= maxVisibleItems.value) {
		visibleItemLimit.value = MAX_JUMP_BACK_IN
		localStorage.removeItem(STORAGE_KEY)
	} else {
		visibleItemLimit.value = clamped
		localStorage.setItem(STORAGE_KEY, String(clamped))
	}
}

function getRowResizeTarget(count: number, rowDelta: number) {
	return rowDelta < 0
		? (Math.ceil(count / columnCount.value) + rowDelta) * columnCount.value
		: count + rowDelta * columnCount.value
}

function adjustVisibleItemLimit(rowDelta: number) {
	const target = getRowResizeTarget(visibleItemCount.value, rowDelta)
	if (target < minVisibleItems.value || target > maxVisibleItems.value) {
		flashOverdrag()
	}
	setVisibleItemLimit(target)
}

let dragStartY = 0
let dragStartCount = 0
let wasOverdragging = false
let overdragTimeout: ReturnType<typeof setTimeout> | undefined

function clearOverdragFlash() {
	showOverdrag.value = false
	if (overdragTimeout) {
		clearTimeout(overdragTimeout)
		overdragTimeout = undefined
	}
}

function flashOverdrag() {
	showOverdrag.value = true
	if (overdragTimeout) clearTimeout(overdragTimeout)
	overdragTimeout = setTimeout(() => {
		showOverdrag.value = false
		overdragTimeout = undefined
	}, 500)
}

function onResizePointerDown(event: PointerEvent) {
	if (!canResize.value) return
	event.preventDefault()
	resizing.value = true
	wasOverdragging = false
	clearOverdragFlash()
	dragStartY = event.clientY
	dragStartCount = visibleItemCount.value
	document.body.classList.add('recent-worlds-resizing')
	const handle = event.currentTarget as HTMLElement
	handle.setPointerCapture(event.pointerId)
}

function onResizePointerMove(event: PointerEvent) {
	if (!resizing.value) return
	const rowDelta = Math.round((event.clientY - dragStartY) / ROW_DRAG_DISTANCE)
	const target = getRowResizeTarget(dragStartCount, rowDelta)
	const isOverdragging = target < minVisibleItems.value || target > maxVisibleItems.value
	if (isOverdragging && !wasOverdragging) {
		flashOverdrag()
	}
	wasOverdragging = isOverdragging
	setVisibleItemLimit(target)
}

function endResize(event?: PointerEvent) {
	if (!resizing.value) return
	resizing.value = false
	wasOverdragging = false
	clearOverdragFlash()
	document.body.classList.remove('recent-worlds-resizing')
	const target = event?.currentTarget as HTMLElement | undefined
	if (event && target?.hasPointerCapture(event.pointerId)) {
		target.releasePointerCapture(event.pointerId)
	}
}

type BaseJumpBackInItem = {
	sort_time: Dayjs
	instance: GameInstance
	newly_added?: boolean
}

type InstanceJumpBackInItem = BaseJumpBackInItem & {
	type: 'instance'
}

type WorldJumpBackInItem = BaseJumpBackInItem & {
	type: 'world'
	world: WorldWithInstance
}

type JumpBackInItem = InstanceJumpBackInItem | WorldJumpBackInItem

const showWorlds = computed(() => appSettings.showJumpIn)

const recentWorldsQuery = useQuery(
	queryOptions({
		...recentWorldsQueryOptions(MAX_JUMP_BACK_IN),
		enabled: showWorlds,
		// Kept for the app's lifetime so every return to Home shows the last list at once.
		gcTime: Infinity,
	}),
)
const loading = computed(() => showWorlds.value && recentWorldsQuery.isLoading.value)
const worldItems = computed<WorldJumpBackInItem[]>(() => {
	if (!showWorlds.value) return []
	return (recentWorldsQuery.data.value ?? []).flatMap<WorldJumpBackInItem>((world) => {
		const instance = props.recentInstances.find((instance) => instance.id === world.instance_id)
		if (!instance || !world.last_played) return []
		return [{ type: 'world', sort_time: dayjs(world.last_played), world, instance }]
	})
})

const jumpBackInItems = computed<JumpBackInItem[]>(() => {
	const worlds = [...worldItems.value]
	const instanceItems: InstanceJumpBackInItem[] = []
	for (const instance of props.recentInstances) {
		const worldItem = worlds.find((item) => item.instance.id === instance.id)
		const recordedLastPlayed = instance.last_played ? dayjs(instance.last_played) : undefined
		const localLastPlayed = locallyPlayedInstances.value[instance.id]
		const lastPlayed =
			localLastPlayed && (!recordedLastPlayed || localLastPlayed.isAfter(recordedLastPlayed))
				? localLastPlayed
				: recordedLastPlayed
		const newlyAdded = !lastPlayed
		if (worldItem && (!lastPlayed || !lastPlayed.isAfter(worldItem.sort_time))) continue
		if (worldItem) worlds.splice(worlds.indexOf(worldItem), 1)

		instanceItems.push({
			type: 'instance',
			sort_time: lastPlayed ?? dayjs(instance.created),
			instance: instance,
			newly_added: newlyAdded,
		})
	}

	const items: JumpBackInItem[] = [...worlds, ...instanceItems]
	items.sort((a, b) => b.sort_time.diff(a.sort_time))
	let newInstanceCount = 0
	return items
		.filter((item) => {
			if (item.type !== 'instance' || !item.newly_added) return true
			if (newInstanceCount >= MAX_NEW_INSTANCES) return false
			newInstanceCount++
			return true
		})
		.slice(0, MAX_JUMP_BACK_IN)
})

// Only the first load after launch has nothing to show. It holds the space the list took last time
// with static placeholders, so Home does not reflow when the worlds arrive.
const storedShownCount = Number.parseInt(localStorage.getItem(SHOWN_COUNT_STORAGE_KEY) ?? '', 10)
const placeholderCount = computed(() =>
	Number.isFinite(storedShownCount)
		? Math.max(1, Math.min(storedShownCount, visibleItemLimit.value))
		: visibleItemCount.value,
)
watch(
	[loading, visibleItemCount],
	([isLoading, count]) => {
		if (!isLoading && count > 0) localStorage.setItem(SHOWN_COUNT_STORAGE_KEY, String(count))
	},
	{ immediate: true },
)

function markInstancePlayed(item: InstanceJumpBackInItem) {
	const lastPlayed = dayjs()
	locallyPlayedInstances.value = {
		...locallyPlayedInstances.value,
		[item.instance.id]: lastPlayed,
	}
}

const serverWorlds = computed(() =>
	jumpBackInItems.value.flatMap((item) =>
		item.type === 'world' && item.world.type === 'server'
			? [
					{
						instance: item.instance,
						address: item.world.address,
						managed: item.world.source === 'linked_server_project',
					},
				]
			: [],
	),
)
const serverInstances = computed(() => [
	...new Map(serverWorlds.value.map(({ instance }) => [instance.id, instance])).values(),
])
const protocolQueries = useQueries({
	queries: computed(() =>
		serverInstances.value.map((instance) => ({
			...instanceProtocolQueryOptions(instance),
			select: (protocol: ProtocolVersion | null) => ({ instanceId: instance.id, protocol }),
		})),
	),
})
const protocolVersions = computed(() => {
	const versions: Record<string, ProtocolVersion | null | undefined> = {}
	for (const query of protocolQueries.value) {
		if (query.data) versions[query.data.instanceId] = query.data.protocol
	}
	return versions
})
const serversToPing = computed(() => {
	const servers = new Map<
		string,
		{ address: string; protocol: ProtocolVersion | null; managed: boolean }
	>()
	for (const { instance, address, managed } of serverWorlds.value) {
		const protocol = protocolVersions.value[instance.id]
		const index = serverInstances.value.findIndex((server) => server.id === instance.id)
		if (!managed && protocol === undefined && !protocolQueries.value[index]?.isError) continue
		if (!servers.has(address)) {
			servers.set(address, { address, protocol: managed ? null : (protocol ?? null), managed })
		}
	}
	return [...servers.values()]
})
const serverQueries = useQueries({
	queries: computed(() =>
		serversToPing.value.map(({ address, protocol, managed }) => ({
			...serverStatusQueryOptions(address, protocol),
			refetchInterval: managed ? 30_000 : undefined,
			select: (status: ServerStatus) => ({
				address,
				status,
				renderedMotd: status.description ? autoToHTML(status.description) : undefined,
			}),
		})),
	),
})
const serverData = computed(() => {
	const data: Record<string, ServerData> = {}
	for (const [index, query] of serverQueries.value.entries()) {
		const address = serversToPing.value[index]?.address
		if (!address) continue
		data[address] = {
			refreshing: query.isPending && !query.isError,
			status: query.isError ? undefined : query.data?.status,
			renderedMotd: query.isError ? undefined : query.data?.renderedMotd,
		}
	}
	return data
})

function refreshServer(address: string) {
	const server = serversToPing.value.find((server) => server.address === address)
	if (!server) return
	void queryClient.refetchQueries(
		{ queryKey: serverStatusQueryOptions(address, server.protocol).queryKey, exact: true },
		{ cancelRefetch: false },
	)
}

let refreshTimer: ReturnType<typeof setTimeout> | undefined
let refreshRequested = false
let refreshingWorlds = false
let disposed = false

function scheduleWorldsRefresh() {
	if (disposed || !showWorlds.value) return
	refreshRequested = true
	if (refreshTimer || refreshingWorlds) return
	refreshTimer = setTimeout(() => {
		refreshTimer = undefined
		void refreshWorlds()
	}, 250)
}

async function refreshWorlds() {
	refreshRequested = false
	refreshingWorlds = true
	try {
		await queryClient.invalidateQueries({ queryKey: recentWorldsKey }, { cancelRefetch: false })
	} finally {
		refreshingWorlds = false
		if (refreshRequested) scheduleWorldsRefresh()
	}
}

watch(recentWorldsQuery.error, (error) => {
	if (error) handleError(error)
})

async function joinWorld(world: WorldWithInstance, instance?: GameInstance) {
	if (instance?.launch_blocked) return
	console.log(`Joining world ${getWorldIdentifier(world)}`)
	if (world.type === 'server') {
		await start_join_server(world.instance_id, world.address).catch(handleError)
		if (instance) {
			trackEvent('InstanceStart', {
				loader: instance.loader,
				game_version: instance.game_version,
				source: 'WorldItem',
			})
		}
	} else if (world.type === 'singleplayer') {
		await start_join_singleplayer_world(world.instance_id, world.path).catch(handleError)
	}
}

async function playInstance(instance: GameInstance) {
	if (instance.launch_blocked) return
	await run(instance.id)
		.catch((err) => handleSevereError(err, { instanceId: instance.id }))
		.finally(() => {
			trackEvent('InstanceStart', {
				loader: instance.loader,
				game_version: instance.game_version,
				source: 'WorldItem',
			})
		})
}

async function stopInstance(path: string) {
	await kill(path).catch(handleError)
	trackEvent('InstanceStop', {
		source: 'RecentWorldsList',
	})
}

const currentInstance = ref<string>()
const currentWorld = ref<string>()

const processesQuery = useRunningProcesses()
const runningInstances = computed(() =>
	(processesQuery.data.value ?? []).map((process) => process.instance_id),
)
watch(runningInstances, (running, previous) => {
	if (
		currentInstance.value &&
		previous.includes(currentInstance.value) &&
		!running.includes(currentInstance.value)
	) {
		currentInstance.value = undefined
		currentWorld.value = undefined
	}
})
useAppEvent('process', scheduleWorldsRefresh)
useAppEvent('instance', (event) => {
	if (event.event !== 'screenshots_updated' && event.event !== 'synced') scheduleWorldsRefresh()
})

onUnmounted(() => {
	disposed = true
	clearTimeout(refreshTimer)
	document.body.classList.remove('recent-worlds-resizing')
	clearOverdragFlash()
})
</script>

<template>
	<Accordion
		v-if="loading || jumpBackInItems.length > 0"
		open-by-default
		class="jump-in"
		button-class="group mt-1 mb-3 flex w-fit cursor-pointer items-center border-0 bg-transparent p-0 text-left"
	>
		<template #title>
			<span class="flex items-center gap-1 text-2xl font-semibold leading-none text-contrast mr-1">
				{{ formatMessage(messages.jumpIn) }}
			</span>
		</template>
		<div ref="itemsGrid" class="grid-when-huge relative flex w-full flex-col gap-3">
			<template v-if="loading">
				<div
					v-for="index in placeholderCount"
					:key="index"
					class="h-20 rounded-xl border border-solid border-surface-4 bg-bg-raised"
				/>
			</template>
			<TransitionGroup v-else name="jump-back-in-item">
				<div
					v-for="item in visibleJumpBackInItems"
					:key="`${item.instance.id}-${item.type === 'world' ? getWorldIdentifier(item.world) : 'instance'}`"
					class="jump-back-in-item min-w-0"
				>
					<WorldItem
						v-if="item.type === 'world'"
						:world="item.world"
						:playing-instance="runningInstances.includes(item.instance.id)"
						:playing-world="
							currentInstance === item.instance.id &&
							currentWorld === getWorldIdentifier(item.world)
						"
						:refreshing="
							item.world.type === 'server'
								? (serverData[item.world.address]?.refreshing ?? true) &&
									!serverData[item.world.address]?.status
								: undefined
						"
						:supports-server-quick-play="
							item.world.type === 'server' &&
							hasServerQuickPlaySupport(gameVersions, item.instance.game_version || '')
						"
						:supports-world-quick-play="
							item.world.type === 'singleplayer' &&
							hasWorldQuickPlaySupport(gameVersions, item.instance.game_version || '')
						"
						:launch-blocked="item.instance.launch_blocked"
						:server-status="
							item.world.type === 'server' ? serverData[item.world.address]?.status : undefined
						"
						:rendered-motd="
							item.world.type === 'server'
								? serverData[item.world.address]?.renderedMotd
								: undefined
						"
						:current-protocol="protocolVersions[item.instance.id]"
						:game-mode="
							item.world.type === 'singleplayer' ? GAME_MODES[item.world.game_mode] : undefined
						"
						:instance-id="item.instance.id"
						:instance-name="item.instance.name"
						:instance-icon="item.instance.icon_path ?? undefined"
						@refresh="() => (item.world.type === 'server' ? refreshServer(item.world.address) : {})"
						@update="scheduleWorldsRefresh"
						@play="
							() => {
								currentInstance = item.instance.id
								currentWorld = getWorldIdentifier(item.world)
								joinWorld(item.world, item.instance)
							}
						"
						@play-instance="
							() => {
								currentInstance = item.instance.id
								playInstance(item.instance)
							}
						"
						@stop="() => stopInstance(item.instance.id)"
					/>
					<InstanceItem
						v-else
						:instance="item.instance"
						:last_played="item.sort_time"
						:newly-added="item.newly_added"
						@play="() => markInstancePlayed(item)"
					/>
				</div>
			</TransitionGroup>
			<div
				v-if="canResize"
				v-tooltip="resizing ? null : formatMessage(messages.resize)"
				role="separator"
				tabindex="0"
				aria-orientation="horizontal"
				:aria-label="formatMessage(messages.resize)"
				:aria-valuemin="minVisibleItems"
				:aria-valuemax="maxVisibleItems"
				:aria-valuenow="visibleItemCount"
				class="group/resize relative col-span-full inset-x-0 bottom-0 flex h-6 -mt-3 w-1/3 mx-auto cursor-ns-resize touch-none select-none items-center justify-center focus-visible:outline-none"
				@pointerdown="onResizePointerDown"
				@pointermove="onResizePointerMove"
				@pointerup="endResize"
				@pointercancel="endResize"
				@keydown.up.prevent="adjustVisibleItemLimit(-1)"
				@keydown.down.prevent="adjustVisibleItemLimit(1)"
				@keydown.home.prevent="setVisibleItemLimit(minVisibleItems)"
				@keydown.end.prevent="setVisibleItemLimit(maxVisibleItems)"
			>
				<span
					class="h-1 rounded-full transition-all duration-150 ease-out motion-reduce:transition-none"
					:class="[
						resizing ? 'w-10' : 'w-8 group-hover/resize:w-10 group-focus-visible/resize:w-10',
						showOverdrag
							? 'bg-red'
							: resizing
								? 'bg-contrast'
								: 'bg-surface-5 group-hover/resize:bg-secondary group-focus-visible/resize:bg-secondary',
					]"
				/>
			</div>
		</div>
	</Accordion>
</template>
<style scoped lang="scss">
.grid-when-huge {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(670px, 1fr));
}

.jump-back-in-item {
	height: 5rem;
	overflow: hidden;
}

/* Material 3 motion: entering uses emphasized decelerate, leaving emphasized accelerate. */
.jump-in > :deep(.accordion-content) {
	transition: grid-template-rows 200ms cubic-bezier(0.3, 0, 0.8, 0.15);
}

.jump-in > :deep(.accordion-content.open) {
	transition: grid-template-rows 400ms cubic-bezier(0.05, 0.7, 0.1, 1);
}

.jump-back-in-item {
	transition:
		opacity 400ms cubic-bezier(0.05, 0.7, 0.1, 1),
		transform 400ms cubic-bezier(0.05, 0.7, 0.1, 1);

	@for $i from 2 through 5 {
		&:nth-child(#{$i}) {
			transition-delay: ($i - 1) * 35ms;
		}
	}
}

.accordion-content:not(.open) .jump-back-in-item {
	opacity: 0;
	transform: translateY(-0.75rem);
	transition:
		opacity 200ms cubic-bezier(0.3, 0, 0.8, 0.15),
		transform 200ms cubic-bezier(0.3, 0, 0.8, 0.15);
}

.jump-back-in-item.jump-back-in-item-enter-active {
	transition:
		opacity 300ms cubic-bezier(0.05, 0.7, 0.1, 1),
		transform 300ms cubic-bezier(0.05, 0.7, 0.1, 1),
		height 300ms cubic-bezier(0.05, 0.7, 0.1, 1),
		margin-top 300ms cubic-bezier(0.05, 0.7, 0.1, 1);
}

.jump-back-in-item.jump-back-in-item-leave-active {
	transition:
		opacity 200ms cubic-bezier(0.3, 0, 0.8, 0.15),
		transform 200ms cubic-bezier(0.3, 0, 0.8, 0.15),
		height 200ms cubic-bezier(0.3, 0, 0.8, 0.15),
		margin-top 200ms cubic-bezier(0.3, 0, 0.8, 0.15);
}

/* The negative margin cancels the flex gap so the list shrinks to exactly its final height. */
.jump-back-in-item-enter-from,
.jump-back-in-item-leave-to {
	opacity: 0;
	transform: translateY(-0.75rem);
	height: 0;
	margin-top: -0.75rem;
}

@media (prefers-reduced-motion: reduce) {
	.jump-in > :deep(.accordion-content),
	.jump-back-in-item,
	.accordion-content:not(.open) .jump-back-in-item,
	.jump-back-in-item.jump-back-in-item-enter-active,
	.jump-back-in-item.jump-back-in-item-leave-active {
		transition: none;
	}
}
</style>

<style lang="scss">
body.recent-worlds-resizing,
body.recent-worlds-resizing * {
	cursor: ns-resize !important;
}
</style>
