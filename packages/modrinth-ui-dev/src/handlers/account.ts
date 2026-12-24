import type { App } from '../app.ts'
import { type Commands, type Route, route } from '../backend.ts'
import { MODRINTH_API } from '../public-api.ts'

/** The made-up Modrinth account. Requests that name it never reach the real API. */
export const USER = {
	id: 'uiDevUsr',
	username: 'ui-dev',
	bio: 'A made-up account for looking around Modrinth App.',
	created: '2024-01-01T00:00:00Z',
	role: 'developer',
	// Modrinth Plus, which also turns the ads off.
	badges: 1,
	email: 'ui-dev@example.com',
	email_verified: true,
	has_password: true,
	auth_providers: [],
}

const MINECRAFT_ID = '00000000-0000-4000-8000-000000000001'
const MANY_YEARS = '2099-01-01T00:00:00Z'

/** What Modrinth gives a new account: the defaults in `apps/labrinth/src/models/v3/preferences.rs`. */
const NEW_PREFERENCES: Record<string, object> = {
	appearance: { auto: false, theme: 'dark' },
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
		mods: 'rows',
		plugins: 'rows',
		datapacks: 'rows',
		shaders: 'grid',
		resourcepacks: 'grid',
		modpacks: 'rows',
		servers: 'rows',
		users: 'rows',
	},
	sidebars: { right_aligned_search: false, left_aligned_content: false },
	social: {
		friend_privacy: 'everyone',
		shared_instances_privacy: 'everyone',
		hosting_access_privacy: 'everyone',
		activity_privacy: 'friends',
	},
	dismissals: { discord_role_banner: false },
}

/** A real account, since the app reads names and pictures of others from Modrinth. */
export const FRIEND = { id: 'TEZXhE2U', username: 'jellysquid3' }

export function accountHandlers(app: App) {
	const session = { session: 'ui-dev', expires: MANY_YEARS, user_id: USER.id, active: true }
	const player = {
		profile: { id: MINECRAFT_ID, name: 'UiDev', skins: [], capes: [] },
		access_token: 'ui-dev',
		refresh_token: 'ui-dev',
		expires: MANY_YEARS,
		active: true,
	}
	let signedIn = true
	let players = [player]
	let preferences = NEW_PREFERENCES

	const isUser = (id: string) => id === USER.id || id === USER.username
	const userOr = (id: string, path: string) =>
		isUser(id) ? USER : app.publicApi.modrinth(`/v3/user/${id}${path}`)
	const listOr = (id: string, path: string) =>
		isUser(id) ? [] : app.publicApi.modrinth(`/v3/user/${id}${path}`)
	const updatePreferences = (patch: Record<string, object>) => {
		const sections = Object.entries(patch).map(([name, values]) => [
			name,
			{ ...preferences[name], ...values },
		])
		preferences = { ...preferences, ...Object.fromEntries(sections) }
		return preferences
	}

	const commands = {
		'plugin:mr-auth|get': () => (signedIn ? session : null),
		'plugin:mr-auth|get_all': () => (signedIn ? [session] : []),
		'plugin:mr-auth|modrinth_login': () => {
			signedIn = true
			return session
		},
		'plugin:mr-auth|logout': () => {
			signedIn = false
		},
		'plugin:mr-auth|remove_account': () => {
			signedIn = false
		},
		'plugin:auth|get_users': () => players,
		'plugin:auth|get_default_user': () => players[0]?.profile.id ?? null,
		'plugin:auth|login': () => {
			players = [player]
			return player
		},
		'plugin:auth|remove_user': () => {
			players = []
		},
		'plugin:users|get_user_profile': ({ userId }: { userId: string }) => userOr(userId, ''),
		'plugin:users|get_user_projects': ({ userId }: { userId: string }) =>
			listOr(userId, '/projects'),
		'plugin:users|get_user_organizations': ({ userId }: { userId: string }) =>
			listOr(userId, '/organizations'),
		'plugin:users|get_user_collections': ({ userId }: { userId: string }) =>
			listOr(userId, '/collections'),
		'plugin:users|search_user': ({ query }: { query: string }) =>
			app.publicApi.modrinth(`/v3/users/search?query=${encodeURIComponent(query)}`),
		'plugin:friends|friends': () => [
			{
				id: USER.id,
				friend_id: FRIEND.id,
				accepted: true,
				created: '2026-01-01T12:00:00Z',
				last_seen: null,
			},
		],
		'plugin:friends|friend_statuses': () => [
			{ user_id: FRIEND.id, instance_name: null, last_update: new Date().toISOString() },
		],
		'plugin:users|get_user_preferences': () => preferences,
		'plugin:users|patch_user_preferences': (args: { preferences: Record<string, object> }) =>
			updatePreferences(args.preferences),
	} satisfies Commands

	const currentUser = () =>
		signedIn ? USER : Response.json({ error: 'unauthorized' }, { status: 401 })
	const routes: ReadonlyArray<Route> = [
		route('GET labrinth /v2/user', currentUser),
		route('GET labrinth /v3/user', currentUser),
		route('GET labrinth /v2/user/:id', ({ id }) =>
			isUser(id) ? USER : app.publicApi.get(`${MODRINTH_API}/v2/user/${id}`),
		),
		route('GET labrinth /v3/user/:id', ({ id }) =>
			isUser(id) ? USER : app.publicApi.get(`${MODRINTH_API}/v3/user/${id}`),
		),
		route('GET labrinth /v3/user/:id/preferences', () => preferences),
	]
	return { commands, routes }
}
