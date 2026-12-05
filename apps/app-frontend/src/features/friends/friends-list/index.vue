<script setup lang="ts">
import {
	MailIcon,
	ServerInviteFriendsIllustration,
	UserIcon,
	UserPlusIcon,
	XIcon,
} from '@modrinth/assets'
import {
	Avatar,
	Button,
	Combobox,
	type ComboboxOption,
	defineMessages,
	IconButton,
	injectNotificationManager,
	useRelativeTime,
	UserAvatar,
	useVIntl,
} from '@modrinth/ui'
import { useQuery } from '@tanstack/vue-query'
import { refDebounced } from '@vueuse/core'
import Fuse from 'fuse.js'
import { computed, ref, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'

import ModalWrapper from '@/components/ui/modal/ModalWrapper.vue'
import { useAppSettings } from '@/composables/use-app-settings.ts'
import type { FriendWithUserData } from '@/helpers/friends.ts'
import type { ModrinthCredentials } from '@/helpers/mr_auth'
import { get as getSettings, set as setSettings } from '@/helpers/settings.ts'
import { search_user } from '@/helpers/users.ts'

import { useFriends } from '../use-friends'
import { useFriendActivity } from './activity'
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

const router = useRouter()
const activity = useFriendActivity()
const search = ref('')
const searchBox = useTemplateRef('searchBox')
const friendInvitesModal = ref()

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
const friendMatches = computed(() =>
	searchQuery.value
		? new Fuse(sortedFriends.value, fuzzy).search(searchQuery.value).map((x) => x.item)
		: [],
)

const activeFriends = computed<FriendWithUserData[]>(() =>
	sortedFriends.value.filter((x) => !!x.status && x.online && x.accepted),
)
const onlineFriends = computed<FriendWithUserData[]>(() =>
	sortedFriends.value.filter((x) => x.online && !x.status && x.accepted),
)
const offlineFriends = computed<FriendWithUserData[]>(() =>
	sortedFriends.value.filter((x) => !x.online && x.accepted),
)
const pendingFriends = computed(() =>
	sortedFriends.value
		.filter((x) => !x.accepted && x.id !== userCredentials.value?.user_id)
		.slice()
		.sort((a, b) => b.created.diff(a.created)),
)

// Accounts are found by username prefix, which the backend answers from its index.
const peopleQuery = refDebounced(searchQuery, 200)
const { data: searchedPeople, isFetching } = useQuery({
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
const searchingPeople = computed(
	() =>
		searchQuery.value.length >= 2 && (peopleQuery.value !== searchQuery.value || isFetching.value),
)

// Friends first, then people to add. Each option's value is a user id, which finds its face here.
type Face = { avatar: string | null; online: boolean; add: boolean }
const faces = computed(
	() =>
		new Map([
			...friendMatches.value.map((friend): [string, Face] => [
				friend.id,
				{ avatar: friend.avatar, online: friend.online, add: false },
			]),
			...people.value.map((person): [string, Face] => [
				person.id,
				{ avatar: person.avatar_url, online: false, add: true },
			]),
		]),
)
const searchOptions = computed(() => {
	const friendOptions = friendMatches.value.map((friend): ComboboxOption<string> => ({
		value: friend.id,
		label: friend.username,
		subLabel: activity(friend).text,
		action: () => router.push(`/user/${encodeURIComponent(friend.username)}`),
	}))
	const personOptions = people.value.map((person): ComboboxOption<string> => ({
		value: person.id,
		label: person.username,
		action: () =>
			requestFriend({ id: person.id, username: person.username, avatarUrl: person.avatar_url }),
	}))
	return friendOptions.length && personOptions.length
		? [...friendOptions, { type: 'divider' as const }, ...personOptions]
		: [...friendOptions, ...personOptions]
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

const incomingRequests = computed(() =>
	userFriends.value
		.filter((x) => !x.accepted && x.id === userCredentials.value?.user_id)
		.slice()
		.sort((a, b) => b.created.diff(a.created)),
)

function addFriend(friend: FriendWithUserData) {
	acceptFriend(friend)
}

function removeFriend(friend: FriendWithUserData) {
	removeFriendRecord(friend)
}

defineExpose({ focusSearch: () => searchBox.value?.focus() })

const messages = defineMessages({
	viewFriendRequests: {
		id: 'friends.action.view-friend-requests',
		defaultMessage: '{count} friend {count, plural, one {request} other {requests}}',
	},
	searchFriends: {
		id: 'friends.search-friends-placeholder',
		defaultMessage: 'Search or add friends',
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
	searching: {
		id: 'friends.search.searching',
		defaultMessage: 'Searching…',
	},
	noMatches: {
		id: 'friends.search.no-matches',
		defaultMessage: 'No one by that name',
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
		defaultMessage: 'Search for friends by name to see what they are playing and join them.',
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
	<div class="flex flex-col gap-3">
		<template v-if="loading">
			<div v-for="n in 4" :key="n" class="flex gap-3 items-center">
				<div class="size-9 shrink-0 bg-button-bg rounded-full"></div>
				<div class="h-3 bg-button-bg rounded-full w-1/2"></div>
			</div>
		</template>
		<template v-else>
			<div v-if="userCredentials" class="flex items-center gap-2">
				<Combobox
					ref="searchBox"
					class="min-w-0 flex-1"
					:options="[]"
					:search-options="searchOptions"
					searchable
					disable-search-filter
					focus-first
					show-search-icon
					:show-chevron="false"
					:listbox="false"
					:sync-with-selection="false"
					:min-search-length-to-open="1"
					:search-placeholder="formatMessage(messages.searchFriends)"
					:no-options-message="
						formatMessage(searchingPeople ? messages.searching : messages.noMatches)
					"
					@search-input="search = $event"
				>
					<template #option="{ item }">
						<span class="flex w-full min-w-0 items-center gap-3">
							<UserAvatar
								:src="faces.get(item.value)?.avatar"
								size="32px"
								:badge="faces.get(item.value)?.online"
							/>
							<span class="flex min-w-0 flex-1 flex-col">
								<span class="truncate text-base text-contrast">{{ item.label }}</span>
								<span v-if="item.subLabel" class="truncate text-sm text-secondary">
									{{ item.subLabel }}
								</span>
							</span>
							<UserPlusIcon
								v-if="faces.get(item.value)?.add"
								class="size-5 shrink-0 text-secondary"
							/>
						</span>
					</template>
				</Combobox>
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
			<div
				v-if="!userCredentials || sortedFriends.length === 0"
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
				<Button v-if="!userCredentials" class="w-full" @click="signIn">
					<UserIcon />
					{{ formatMessage(messages.signIn) }}
				</Button>
			</div>
			<div v-else class="flex flex-col gap-3">
				<FriendsSection
					v-for="section in sections"
					:key="section.setting"
					:open-by-default="!isFriendsSectionCollapsed(section.setting)"
					:friends="section.friends"
					:heading="formatMessage(section.heading)"
					:remove-friend="removeFriend"
					@on-open="setFriendsSectionCollapsed(section.setting, false)"
					@on-close="setFriendsSectionCollapsed(section.setting, true)"
				/>
			</div>
		</template>
	</div>
</template>
