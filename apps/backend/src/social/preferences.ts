import type { PreferencesUpdate, UserPreferences } from '@amberite/contracts/schema/backend'
import { Effect } from 'effect'

import { Db } from '../common/services'
import type { UserRow } from '../common/types'

const defaultPreferences: UserPreferences = {
	appearance: { auto: false, theme: 'cocoa' },
	behavior: {
		minimize_app: false,
		refocus_on_game_close: false,
		hide_right_sidebar: false,
		show_jump_in: true,
		compact_instance_cards: false,
		show_play_time: true,
		hide_nametag: false,
		show_all_screenshots: true,
		show_files_tab_in_instances: true,
		show_worlds_tab_in_instances: true,
		show_screenshots_tab_in_instances: false,
		show_skin_selector_in_sidebar: true,
		quick_instance_count: 20,
		warn_on_unknown_modpacks: true,
		skip_non_essential_warnings: false,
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
	sidebars: { right_aligned_search: false, left_aligned_content: false },
	social: {
		friend_privacy: 'everyone',
		shared_instances_privacy: 'friends',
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

export function preferences(user: UserRow): UserPreferences {
	// Only `EditPreferences` writes it, with values the contract checked.
	const stored: PreferencesUpdate = JSON.parse(user.preferences)
	return merged(defaultPreferences, stored)
}

export function patchPreferences(user: UserRow, update: PreferencesUpdate): UserPreferences {
	return merged(preferences(user), update)
}

export const blockedEitherWay = (first: string, second: string) =>
	Effect.gen(function* () {
		const db = yield* Db
		const block = yield* db.first(
			'SELECT 1 FROM blocks WHERE (user_id = ? AND blocked_id = ?) OR (user_id = ? AND blocked_id = ?)',
			first,
			second,
			second,
			first,
		)
		return Boolean(block)
	})

/**
 * Which of `recipientIds` `senderId` may invite to a shared instance: neither blocks the other,
 * and each recipient's `shared_instances_privacy` lets the sender in. One read for the whole list.
 */
export const invitableUsers = (senderId: string, recipientIds: readonly string[]) =>
	Effect.gen(function* () {
		if (!recipientIds.length) return new Set<string>()
		const db = yield* Db
		const users = yield* db.all<UserRow & { friend: number }>(
			`SELECT u.*, EXISTS (SELECT 1 FROM friends f WHERE f.accepted = 1 AND ((f.user_id = ?1 AND f.friend_id = u.id) OR (f.user_id = u.id AND f.friend_id = ?1))) AS friend
		FROM users u WHERE u.id IN (SELECT value FROM json_each(?2)) AND u.id != ?1
		AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id = ?1 AND b.blocked_id = u.id) OR (b.user_id = u.id AND b.blocked_id = ?1))`,
			senderId,
			JSON.stringify(recipientIds),
		)
		return new Set(
			users
				.filter((user) => {
					const privacy = preferences(user).social.shared_instances_privacy
					return privacy === 'everyone' || (privacy === 'friends' && user.friend === 1)
				})
				.map((user) => user.id),
		)
	})
