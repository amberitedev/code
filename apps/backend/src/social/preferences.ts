import type { PreferencesUpdate, UserPreferences } from '@amberite/contracts/backend'
import { idList } from '../common/json'
import * as Effect from 'effect/Effect'

import { all, first } from '../common/services'
import type { UserRow } from '../common/types'

const defaultPreferences: UserPreferences = {
	appearance: { auto: false, theme: 'cocoa' },
	behavior: {
		minimizeApp: false,
		refocusOnGameClose: false,
		hideRightSidebar: false,
		showJumpIn: true,
		compactInstanceCards: false,
		showPlayTime: true,
		hideNametag: false,
		showAllScreenshots: true,
		showFilesTabInInstances: true,
		showWorldsTabInInstances: true,
		showScreenshotsTabInInstances: false,
		showSkinSelectorInSidebar: true,
		quickInstanceCount: 20,
		warnOnUnknownModpacks: true,
		skipNonEssentialWarnings: false,
	},
	localization: { locale: 'en-US' },
	layouts: {
		mods: 'grid',
		plugins: 'grid',
		datapacks: 'grid',
		shaders: 'grid',
		resourcepacks: 'grid',
		modpacks: 'grid',
		servers: 'grid',
		users: 'grid',
	},
	sidebars: { rightAlignedSearch: false, leftAlignedContent: false },
	social: {
		friendPrivacy: 'everyone',
		sharedInstancesPrivacy: 'friends',
		activityPrivacy: 'friends',
	},
}

/** `update` over `base`, section by section. */
function merged(base: UserPreferences, update: PreferencesUpdate): UserPreferences {
	return {
		appearance: { ...base.appearance, ...update.appearance },
		behavior: { ...base.behavior, ...update.behavior },
		localization: { ...base.localization, ...update.localization },
		layouts: { ...base.layouts, ...update.layouts },
		sidebars: { ...base.sidebars, ...update.sidebars },
		social: { ...base.social, ...update.social },
	}
}

/** What the account chose. It keeps no defaults, so a device can tell a choice from none. */
export function chosenPreferences(user: UserRow): PreferencesUpdate {
	// Only `EditPreferences` writes it, with values the contract checked.
	return JSON.parse(user.preferences)
}

export const withDefaults = (chosen: PreferencesUpdate): UserPreferences =>
	merged(defaultPreferences, chosen)

export const preferences = (user: UserRow) => withDefaults(chosenPreferences(user))

/** Whether the account hides from its friends that it is online and what it plays. */
export const activityHidden = (user: UserRow) => preferences(user).social.activityPrivacy === 'none'

/** `update` over what `user` chose, section by section, still without defaults. */
export function patchPreferences(user: UserRow, update: PreferencesUpdate): PreferencesUpdate {
	const chosen = chosenPreferences(user)
	const section = <Key extends keyof PreferencesUpdate>(key: Key) =>
		chosen[key] === undefined && update[key] === undefined
			? {}
			: { [key]: { ...chosen[key], ...update[key] } }
	return {
		...section('appearance'),
		...section('behavior'),
		...section('localization'),
		...section('layouts'),
		...section('sidebars'),
		...section('social'),
	}
}

export const blockedEitherWay = (userId: string, otherId: string) =>
	Effect.map(
		first`SELECT 1 FROM blocks WHERE (user_id = ${userId} AND blocked_id = ${otherId}) OR (user_id = ${otherId} AND blocked_id = ${userId})`,
		Boolean,
	)

/**
 * Which of `recipientIds` `senderId` may invite to a shared instance: neither blocks the other,
 * and each recipient's `sharedInstancesPrivacy` lets the sender in. One read for the whole list.
 */
export const invitableUsers = Effect.fn('social.preferences.invitableUsers')(function* (
	senderId: string,
	recipientIds: readonly string[],
) {
	if (!recipientIds.length) return new Set<string>()
	const users = yield* all<
		UserRow & { friend: number }
	>`SELECT u.*, EXISTS (SELECT 1 FROM friends f WHERE f.accepted = 1 AND ((f.user_id = ${senderId} AND f.friend_id = u.id) OR (f.user_id = u.id AND f.friend_id = ${senderId}))) AS friend
		FROM users u WHERE u.id IN (SELECT value FROM json_each(${idList(recipientIds)})) AND u.id != ${senderId}
		AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = ${senderId} AND b.blocked_id = u.id) OR (b.user_id = u.id AND b.blocked_id = ${senderId}))`
	return new Set(
		users
			.filter((user) => {
				const privacy = preferences(user).social.sharedInstancesPrivacy
				return privacy === 'everyone' || (privacy === 'friends' && user.friend === 1)
			})
			.map((user) => user.id),
	)
})
