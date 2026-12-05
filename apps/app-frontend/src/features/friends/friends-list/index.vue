<script setup lang="ts">
import {
	MailIcon,
	SearchIcon,
	SendIcon,
	ServerInviteFriendsIllustration,
	UserIcon,
	UserPlusIcon,
	XIcon,
} from '@modrinth/assets'
import {
	Avatar,
	Button,
	defineMessages,
	IconButton,
	injectNotificationManager,
	Input,
	useRelativeTime,
	UserAvatar,
	useVIntl,
} from '@modrinth/ui'
import { useQuery } from '@tanstack/vue-query'
import { refDebounced } from '@vueuse/core'
import Fuse from 'fuse.js'
import { computed, ref } from 'vue'

import ModalWrapper from '@/components/ui/modal/ModalWrapper.vue'
import { useAppSettings } from '@/composables/use-app-settings.ts'
import type { FriendWithUserData } from '@/helpers/friends.ts'
import type { ModrinthCredentials } from '@/helpers/mr_auth'
import { get as getSettings, set as setSettings } from '@/helpers/settings.ts'
import { search_user } from '@/helpers/users.ts'

import { useFriends } from '../use-friends'
import FriendsSection from './section.vue'

const { formatMessage } = useVIntl()

const { handleError } = injectNotificationManager()
const formatRelativeTime = useRelativeTime()
const appSettings = useAppSettings()

const props = defineProps<{
	credentials: ModrinthCredentials | null
	signIn: () => void
}>()

type FriendsSectionCollapsedSetting =
	| 'friends_active_collapsed'
	| 'friends_online_collapsed'
	| 'friends_offline_collapsed'
	| 'friends_pending_collapsed'

const friendsSectionSettings = {
	friends_active_collapsed: 'friendsActiveCollapsed',
	friends_online_collapsed: 'friendsOnlineCollapsed',
	friends_offline_collapsed: 'friendsOfflineCollapsed',
	friends_pending_collapsed: 'friendsPendingCollapsed',
} as const

function isFriendsSectionCollapsed(setting: FriendsSectionCollapsedSetting) {
	return appSettings[friendsSectionSettings[setting]]
}

function setFriendsSectionCollapsed(setting: FriendsSectionCollapsedSetting, collapsed: boolean) {
	appSettings[friendsSectionSettings[setting]] = collapsed
	getSettings()
		.then((settings) => {
			settings[setting] = collapsed
			return setSettings(settings)
		})
		.catch(handleError)
}

const userCredentials = computed(() => props.credentials)
const {
	friends: userFriends,
	loading,
	requestFriend,
	acceptFriend,
	removeFriend: removeFriendRecord,
} = useFriends({
	currentUserId: () => userCredentials.value?.user_id,
	getCredentials: () => userCredentials.value,
	onError: handleError,
})

const search = ref('')
const friendInvitesModal = ref()
const username = ref('')
const addFriendModal = ref()

const sortedFriends = computed<FriendWithUserData[]>(() =>
	userFriends.value.slice().sort((a, b) => {
		if (a.last_updated === null && b.last_updated === null) {
			return 0 // Both are null, equal in sorting
		}
		if (a.last_updated === null) {
			return 1 // `a` is null, move it after `b`
		}
		if (b.last_updated === null) {
			return -1 // `b` is null, move it after `a`
		}
		// Both are non-null, sort by date
		return b.last_updated.diff(a.last_updated)
	}),
)
const searchQuery = computed(() => search.value.trim())
// Typos still find a friend; closer names rank first.
const fuzzy = { keys: ['username'], threshold: 0.4, ignoreLocation: true }
const filteredFriends = computed(() =>
	searchQuery.value
		? new Fuse(sortedFriends.value, fuzzy).search(searchQuery.value).map((x) => x.item)
		: sortedFriends.value,
)

const activeFriends = computed<FriendWithUserData[]>(() =>
	filteredFriends.value.filter((x) => !!x.status && x.online && x.accepted),
)
const onlineFriends = computed<FriendWithUserData[]>(() =>
	filteredFriends.value.filter((x) => x.online && !x.status && x.accepted),
)
const offlineFriends = computed<FriendWithUserData[]>(() =>
	filteredFriends.value.filter((x) => !x.online && x.accepted),
)
const pendingFriends = computed(() =>
	filteredFriends.value
		.filter((x) => !x.accepted && x.id !== userCredentials.value?.user_id)
		.slice()
		.sort((a, b) => b.created.diff(a.created)),
)
const onlineCount = computed(() => userFriends.value.filter((x) => x.online && x.accepted).length)

// Accounts are found by username prefix, which the backend answers from its index.
const peopleQuery = refDebounced(searchQuery, 200)
const { data: searchedPeople } = useQuery({
	queryKey: computed(() => ['users', 'search', peopleQuery.value] as const),
	queryFn: () => search_user(peopleQuery.value),
	enabled: computed(() => peopleQuery.value.length >= 2),
	staleTime: 60_000,
})
const people = computed(() => {
	if (!searchQuery.value || !searchedPeople.value) return []
	const known = new Set([userCredentials.value?.user_id, ...userFriends.value.map((x) => x.id)])
	const strangers = searchedPeople.value.filter((x) => !known.has(x.id))
	return new Fuse(strangers, fuzzy).search(searchQuery.value).map((x) => x.item)
})
const sections = computed(() =>
	(
		[
			{
				setting: 'friends_active_collapsed',
				heading: messages.active,
				friends: activeFriends.value,
			},
			{
				setting: 'friends_online_collapsed',
				heading: messages.online,
				friends: onlineFriends.value,
			},
			{
				setting: 'friends_offline_collapsed',
				heading: messages.offline,
				friends: offlineFriends.value,
			},
			{
				setting: 'friends_pending_collapsed',
				heading: messages.pending,
				friends: pendingFriends.value,
			},
		] as const
	).filter((section) => section.friends.length > 0),
)

function addPerson(person: { id: string; username: string; avatar_url: string | null }) {
	requestFriend({ id: person.id, username: person.username, avatarUrl: person.avatar_url })
	search.value = ''
}

// Enter sends a request to the best match among people who are not friends yet.
function addFromSearch() {
	const [best] = people.value
	if (!best) return
	addPerson(best)
}

const incomingRequests = computed(() =>
	userFriends.value
		.filter((x) => !x.accepted && x.id === userCredentials.value?.user_id)
		.slice()
		.sort((a, b) => b.created.diff(a.created)),
)

function addFriendFromModal() {
	const target = username.value.trim()
	if (!target) return

	addFriendModal.value.hide()
	requestFriend({ id: target, username: target })
	username.value = ''
}

function showAddFriendModal() {
	username.value = ''
	addFriendModal.value?.show()
}

function addFriend(friend: FriendWithUserData) {
	acceptFriend(friend)
}

function removeFriend(friend: FriendWithUserData) {
	removeFriendRecord(friend)
}

defineExpose({ showAddFriendModal })

const messages = defineMessages({
	addFriend: {
		id: 'friends.action.add-friend',
		defaultMessage: 'Add a friend',
	},
	addingAFriend: {
		id: 'friends.add-friend.title',
		defaultMessage: 'Adding a friend',
	},
	usernameTitle: {
		id: 'friends.add-friend.username.title',
		defaultMessage: "What's your friend's Modrinth username?",
	},
	usernameDescription: {
		id: 'friends.add-friend.username.description',
		defaultMessage: 'It may be different from their Minecraft username!',
	},
	usernamePlaceholder: {
		id: 'friends.add-friend.username.placeholder',
		defaultMessage: 'Enter Modrinth username...',
	},
	sendFriendRequest: {
		id: 'friends.add-friend.submit',
		defaultMessage: 'Send friend request',
	},
	viewFriendRequests: {
		id: 'friends.action.view-friend-requests',
		defaultMessage: '{count} friend {count, plural, one {request} other {requests}}',
	},
	searchFriends: {
		id: 'friends.search-friends-placeholder',
		defaultMessage: 'Search or add friends',
	},
	friends: {
		id: 'friends.heading',
		defaultMessage: 'Friends',
	},
	pending: {
		id: 'friends.heading.pending',
		defaultMessage: 'Pending',
	},
	active: {
		id: 'friends.heading.active',
		defaultMessage: 'Active',
	},
	online: {
		id: 'friends.heading.online',
		defaultMessage: 'Online',
	},
	offline: {
		id: 'friends.heading.offline',
		defaultMessage: 'Offline',
	},
	onlineCount: {
		id: 'friends.online-count',
		defaultMessage: '{count} online',
	},
	people: {
		id: 'friends.heading.people',
		defaultMessage: 'People',
	},
	sendRequest: {
		id: 'friends.send-request',
		defaultMessage: 'Send a friend request',
	},
	emptyTitle: {
		id: 'friends.empty.title',
		defaultMessage: 'Play with friends',
	},
	friendsSignedOut: {
		id: 'friends.signed-out',
		defaultMessage: 'Sign in to add friends and see what they are playing.',
	},
	friendsEmpty: {
		id: 'friends.empty',
		defaultMessage: 'Add friends to see what they are playing and join them.',
	},
	signIn: {
		id: 'friends.action.sign-in',
		defaultMessage: 'Sign in',
	},
})
</script>

<template>
	<ModalWrapper ref="friendInvitesModal" header="View friend requests">
		<p v-if="incomingRequests.length === 0">You have no pending friend requests :C</p>
		<div v-else class="flex flex-col gap-4 min-w-[40rem]">
			<div v-for="friend in incomingRequests" :key="friend.username" class="flex gap-2">
				<Avatar :src="friend.avatar" class="w-12 h-12 rounded-full" size="2.25rem" circle />
				<div class="grid grid-cols-[1fr_auto] w-full gap-4">
					<div>
						<p class="m-0">
							<template v-if="friend.id === userCredentials?.user_id">
								<span class="text-contrast">{{ friend.username }}</span> sent you a friend request
							</template>
							<template v-else>
								You sent <span class="font-bold">{{ friend.username }}</span> a friend request
							</template>
						</p>
						<p class="m-0 text-sm text-secondary">
							{{ formatRelativeTime(friend.created.toISOString()) }}
						</p>
					</div>
					<div class="flex gap-2">
						<template v-if="friend.id === userCredentials?.user_id">
							<Button type="colored" color="brand" @click="addFriend(friend)">
								<UserPlusIcon />
								Accept
							</Button>
							<Button @click="removeFriend(friend)">
								<XIcon />
								Ignore
							</Button>
						</template>
						<template v-else>
							<Button @click="removeFriend(friend)">
								<XIcon />
								Cancel
							</Button>
						</template>
					</div>
				</div>
			</div>
		</div>
	</ModalWrapper>
	<ModalWrapper ref="addFriendModal" :header="formatMessage(messages.addingAFriend)">
		<div class="min-w-[30rem]">
			<h2 class="m-0 text-base font-medium text-primary">
				{{ formatMessage(messages.usernameTitle) }}
			</h2>
			<p class="m-0 mt-1 text-sm text-secondary leading-tight">
				{{ formatMessage(messages.usernameDescription) }}
			</p>
			<div class="flex items-center gap-2 mt-4">
				<Input
					v-model="username"
					:icon="UserIcon"
					type="text"
					:placeholder="formatMessage(messages.usernamePlaceholder)"
					wrapper-class="flex-1"
					@keyup.enter="addFriendFromModal"
				/>
				<Button
					type="colored"
					color="brand"
					:disabled="username.length === 0"
					@click="addFriendFromModal"
				>
					<SendIcon />
					{{ formatMessage(messages.sendFriendRequest) }}
				</Button>
			</div>
		</div>
	</ModalWrapper>
	<div class="flex flex-col gap-3">
		<div class="flex h-8 items-center gap-2">
			<h3 class="m-0 flex-1 text-base font-semibold text-contrast">
				{{ formatMessage(messages.friends) }}
			</h3>
			<span v-if="onlineCount > 0" class="text-sm text-secondary">
				{{ formatMessage(messages.onlineCount, { count: onlineCount }) }}
			</span>
			<IconButton
				v-if="incomingRequests.length > 0"
				v-tooltip="formatMessage(messages.viewFriendRequests, { count: incomingRequests.length })"
				type="quiet"
				:label="formatMessage(messages.viewFriendRequests, { count: incomingRequests.length })"
				class="relative"
				@click="friendInvitesModal.show"
			>
				<MailIcon />
				<span
					aria-hidden="true"
					class="absolute bg-brand text-brand-inverted text-[8px] top-0.5 px-1 right-0.5 min-w-3 h-3 rounded-full flex items-center justify-center font-bold"
				>
					{{ incomingRequests.length }}
				</span>
			</IconButton>
		</div>
		<template v-if="loading">
			<div v-for="n in 4" :key="n" class="flex gap-3 items-center animate-pulse">
				<div class="size-9 shrink-0 bg-button-bg rounded-full"></div>
				<div class="flex flex-col w-full gap-1.5">
					<div class="h-3 bg-button-bg rounded-full w-1/2"></div>
					<div class="h-2.5 bg-button-bg rounded-full w-3/4"></div>
				</div>
			</div>
		</template>
		<div
			v-else-if="!userCredentials || sortedFriends.length === 0"
			class="flex flex-col items-center gap-3 rounded-xl bg-bg-raised px-4 pb-4 pt-3 text-center card-shadow"
		>
			<img
				:src="ServerInviteFriendsIllustration"
				alt=""
				class="pointer-events-none h-auto w-full max-w-56 select-none"
			/>
			<div class="flex flex-col gap-1">
				<span class="text-base font-semibold text-contrast">
					{{ formatMessage(messages.emptyTitle) }}
				</span>
				<span class="text-sm text-secondary">
					{{ formatMessage(userCredentials ? messages.friendsEmpty : messages.friendsSignedOut) }}
				</span>
			</div>
			<Button v-if="userCredentials" class="w-full" @click="showAddFriendModal">
				<UserPlusIcon />
				{{ formatMessage(messages.addFriend) }}
			</Button>
			<Button v-else class="w-full" @click="signIn">
				<UserIcon />
				{{ formatMessage(messages.signIn) }}
			</Button>
		</div>
		<template v-else>
			<Input
				v-model="search"
				:icon="SearchIcon"
				type="text"
				:placeholder="formatMessage(messages.searchFriends)"
				wrapper-class="w-full"
				@keyup.enter="addFromSearch"
				@keyup.esc="search = ''"
			>
				<template #right>
					<IconButton
						v-tooltip="formatMessage(messages.addFriend)"
						type="quiet"
						size="sm"
						:label="formatMessage(messages.addFriend)"
						@click="showAddFriendModal()"
					>
						<UserPlusIcon />
					</IconButton>
				</template>
			</Input>
			<div class="flex flex-col gap-3">
				<FriendsSection
					v-for="section in sections"
					:key="section.setting"
					:is-searching="!!search"
					:open-by-default="!isFriendsSectionCollapsed(section.setting)"
					:friends="section.friends"
					:heading="formatMessage(section.heading)"
					:remove-friend="removeFriend"
					@on-open="setFriendsSectionCollapsed(section.setting, false)"
					@on-close="setFriendsSectionCollapsed(section.setting, true)"
				/>
				<section v-if="people.length > 0" class="flex flex-col gap-1.5">
					<h3 class="m-0 text-xs font-semibold uppercase tracking-wide text-secondary">
						{{ formatMessage(messages.people) }}
					</h3>
					<div
						v-for="person in people"
						:key="person.id"
						class="flex items-center gap-3 rounded-lg py-1.5"
					>
						<UserAvatar :src="person.avatar_url ?? undefined" size="36px" />
						<span class="min-w-0 flex-1 truncate text-sm font-semibold text-contrast">
							{{ person.username }}
						</span>
						<IconButton
							v-tooltip="formatMessage(messages.sendRequest)"
							type="quiet"
							size="sm"
							:label="formatMessage(messages.sendRequest)"
							@click="addPerson(person)"
						>
							<UserPlusIcon />
						</IconButton>
					</div>
				</section>
			</div>
		</template>
	</div>
</template>
