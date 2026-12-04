<script setup lang="ts">
import { DropdownIcon, MoreVerticalIcon, TrashIcon, UserIcon, XIcon } from '@modrinth/assets'
import type { ButtonMenuOption } from '@modrinth/ui'
import {
	Accordion,
	ContextMenu,
	defineMessages,
	IconButton,
	TeleportOverflowMenu,
	UserAvatar,
	useRelativeTime,
	useVIntl,
} from '@modrinth/ui'
import { useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'

import type { FriendWithUserData } from '@/helpers/friends.ts'

const { formatMessage } = useVIntl()
const formatRelativeTime = useRelativeTime()
const router = useRouter()

// The line under a friend's name: what they're doing, or when they were last around.
function activity(friend: FriendWithUserData): { text: string; class: string } {
	if (!friend.accepted)
		return { text: formatMessage(messages.friendRequestSent), class: 'text-secondary' }
	if (friend.status) return { text: friend.status, class: 'text-green' }
	if (friend.online) return { text: formatMessage(messages.online), class: 'text-primary' }
	if (friend.last_updated)
		return {
			text: formatMessage(messages.lastOnline, {
				time: formatRelativeTime(friend.last_updated.toISOString()),
			}),
			class: 'text-secondary',
		}
	return { text: formatMessage(messages.offline), class: 'text-secondary' }
}

const props = withDefaults(
	defineProps<{
		friends: FriendWithUserData[]
		heading: string
		removeFriend: (friend: FriendWithUserData) => void | Promise<void>
		isSearching?: boolean
		openByDefault?: boolean
	}>(),
	{
		isSearching: false,
		openByDefault: false,
	},
)

const emit = defineEmits<{
	onOpen: []
	onClose: []
}>()

function createContextMenuOptions(friend: FriendWithUserData): ButtonMenuOption[] {
	return [
		{
			id: 'view-profile',
			label: formatMessage(messages.viewProfile),
			icon: UserIcon,
			action: () => openProfile(friend.username),
		},
		friend.accepted
			? {
					id: 'remove-friend',
					label: formatMessage(messages.removeFriend),
					icon: TrashIcon,
					tone: 'red',
					hoverFilledOnly: true,
					action: () => void props.removeFriend(friend),
				}
			: {
					id: 'cancel-request',
					label: formatMessage(messages.cancelRequest),
					icon: XIcon,
					action: () => void props.removeFriend(friend),
				},
	]
}

function openProfile(username: string) {
	void router.push(`/user/${encodeURIComponent(username)}`)
}

const friendOptions = useTemplateRef('friendOptions')

const messages = defineMessages({
	removeFriend: {
		id: 'friends.friend.remove-friend',
		defaultMessage: 'Remove friend',
	},
	online: {
		id: 'friends.friend.online',
		defaultMessage: 'Online',
	},
	offline: {
		id: 'friends.friend.offline',
		defaultMessage: 'Offline',
	},
	lastOnline: {
		id: 'friends.friend.last-online',
		defaultMessage: 'Online {time}',
	},
	friendRequestSent: {
		id: 'friends.friend.request-sent',
		defaultMessage: 'Friend request sent',
	},
	cancelRequest: {
		id: 'friends.friend.cancel-request',
		defaultMessage: 'Cancel request',
	},
	viewProfile: {
		id: 'friends.friend.view-profile',
		defaultMessage: 'View profile',
	},
	friendActionsLabel: {
		id: 'friends.friend.actions.label',
		defaultMessage: 'Friend actions',
	},
})
</script>

<template>
	<ContextMenu ref="friendOptions" :label="formatMessage(messages.friendActionsLabel)" />
	<Accordion
		:open-by-default="openByDefault"
		:force-open="isSearching"
		overflow-visible
		:button-class="
			'group/heading flex w-full items-center gap-2 bg-transparent border-0 p-0 text-secondary' +
			(isSearching ? '' : ' cursor-pointer hover:text-primary transition-colors')
		"
		@on-open="emit('onOpen')"
		@on-close="emit('onClose')"
	>
		<template #button="{ open }">
			<h3
				class="m-0 flex w-full items-center gap-1.5 text-xs font-semibold uppercase tracking-wide"
			>
				{{ heading }}
				<span class="font-medium normal-case tracking-normal">{{ friends.length }}</span>
				<DropdownIcon
					v-if="!isSearching"
					class="ml-auto size-4 shrink-0 transition-transform duration-300"
					:class="{ 'rotate-180': open }"
				/>
			</h3>
		</template>
		<template #default>
			<div class="pt-1.5 flex flex-col">
				<div
					v-for="friend in friends"
					:key="friend.username"
					class="group -mx-2 grid grid-cols-[1fr_auto] items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-button-bg select-none"
					@contextmenu.prevent.stop="
						(event) => friendOptions?.open(event, createContextMenuOptions(friend))
					"
				>
					<RouterLink
						:to="`/user/${encodeURIComponent(friend.username)}`"
						class="grid min-w-0 grid-cols-[auto_1fr] items-center gap-3 text-inherit no-underline no-click-animation"
					>
						<UserAvatar
							:src="friend.avatar"
							size="36px"
							:badge="friend.online"
							:grayscale="!friend.online && friend.accepted"
						/>
						<div class="flex min-w-0 flex-col">
							<span
								class="truncate text-sm font-semibold leading-5"
								:class="friend.online || !friend.accepted ? 'text-contrast' : 'text-primary'"
							>
								{{ friend.username }}
							</span>
							<span class="truncate text-xs leading-4" :class="activity(friend).class">
								{{ activity(friend).text }}
							</span>
						</div>
					</RouterLink>
					<TeleportOverflowMenu
						v-if="friend.accepted"
						type="quiet"
						size="sm"
						label="More options"
						class="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
						:options="[
							{
								id: 'remove-friend',
								label: formatMessage(messages.removeFriend),
								action: () => removeFriend(friend),
								tone: 'red',
							},
						]"
					>
						<MoreVerticalIcon />
						<template #remove-friend>
							<TrashIcon />
							{{ formatMessage(messages.removeFriend) }}
						</template>
					</TeleportOverflowMenu>
					<IconButton
						v-else
						v-tooltip="formatMessage(messages.cancelRequest)"
						type="quiet"
						size="sm"
						:label="formatMessage(messages.cancelRequest)"
						@click="removeFriend(friend)"
					>
						<XIcon />
					</IconButton>
				</div>
			</div>
		</template>
	</Accordion>
</template>
