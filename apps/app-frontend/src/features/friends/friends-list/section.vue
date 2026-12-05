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
	useVIntl,
} from '@modrinth/ui'
import { useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'

import type { FriendWithUserData } from '@/helpers/friends.ts'

import { useFriendActivity } from './activity'

const { formatMessage } = useVIntl()
const router = useRouter()

const activity = useFriendActivity()
// The section already says whether a friend is online, so only playing and pending earn a line.
const detail = (friend: FriendWithUserData) =>
	friend.status || !friend.accepted ? activity(friend) : null

const props = withDefaults(
	defineProps<{
		friends: FriendWithUserData[]
		heading: string
		removeFriend: (friend: FriendWithUserData) => void | Promise<void>
		openByDefault?: boolean
	}>(),
	{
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
		overflow-visible
		button-class="flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-secondary transition-colors hover:text-primary"
		@on-open="emit('onOpen')"
		@on-close="emit('onClose')"
	>
		<template #button="{ open }">
			<h3 class="m-0 flex w-full items-center gap-1.5 text-sm font-normal text-secondary">
				{{ heading }}
				<span class="opacity-70">{{ friends.length }}</span>
				<DropdownIcon
					class="ml-auto size-4 shrink-0 transition-transform duration-300"
					:class="{ 'rotate-180': open }"
				/>
			</h3>
		</template>
		<template #default>
			<div class="pt-1 flex flex-col">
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
								class="truncate text-base"
								:class="
									friend.online || !friend.accepted ? 'font-medium text-primary' : 'text-secondary'
								"
							>
								{{ friend.username }}
							</span>
							<span v-if="detail(friend)" class="truncate text-sm" :class="detail(friend)?.class">
								{{ detail(friend)?.text }}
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
