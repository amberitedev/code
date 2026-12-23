import type { App } from '../app.ts'
import { type Commands, type Route, route } from '../backend.ts'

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
	let preferences: Record<string, unknown> = {}

	const isUser = (id: string) => id === USER.id || id === USER.username
	const userOr = (id: string, path: string) =>
		isUser(id) ? USER : app.publicApi.modrinth(`/v3/user/${id}${path}`)
	const listOr = (id: string, path: string) =>
		isUser(id) ? [] : app.publicApi.modrinth(`/v3/user/${id}${path}`)
	const updatePreferences = (patch: object) => (preferences = { ...preferences, ...patch })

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
		'plugin:users|get_user_preferences': () => preferences,
		'plugin:users|patch_user_preferences': (args: { preferences: object }) =>
			updatePreferences(args.preferences),
	} satisfies Commands

	const currentUser = () =>
		signedIn ? USER : Response.json({ error: 'unauthorized' }, { status: 401 })
	const routes: ReadonlyArray<Route> = [
		route('GET labrinth /v2/user', currentUser),
		route('GET labrinth /v3/user', currentUser),
		route('GET labrinth /v2/user/:id', ({ id }) =>
			isUser(id) ? USER : app.publicApi.get(`https://api.modrinth.com/v2/user/${id}`),
		),
		route('GET labrinth /v3/user/:id', ({ id }) => userOr(id, '')),
		route('GET labrinth /v3/user/:id/preferences', () => preferences),
	]
	return { commands, routes }
}
