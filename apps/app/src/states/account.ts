import type { Notification, User } from '@amberite/contracts/backend'
import type { MinecraftAccount } from '@amberite/contracts/accounts'
import type { Onboarding, OpenRequest } from '@amberite/contracts/host'
import type { Skin, SkinVariant } from '@amberite/contracts/skins'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'

import defaultSkins from '../../../desktop/src/skins/minecraft_skins/assets/default/default_skins.rs?raw'
import { type Fields, page, shared, survival, world } from './instances.ts'
import type { State } from './servers.ts'
import { still, type World } from './world.ts'

const player = (id: number, name: string, active = false): MinecraftAccount => ({
	id: `00000000-0000-4000-8000-00000000000${id}`,
	name,
	active,
})
const players = [player(1, 'UiDev', true), player(2, 'Steve'), player(3, 'jeb_')]

const user = (id: string, username: string): User => ({
	id,
	username,
	displayName: null,
	avatarUrl: null,
	bio: null,
	created: '2026-01-01T12:00:00Z',
	role: 'developer',
	allowFriendRequests: null,
})
const users = [user('me', 'ui-dev'), user('second', 'second-account'), user('third', 'third')]

const constants = new Map(
	Array.from(defaultSkins.matchAll(/const (\w+): &str = "([^"]*)"/g), ([, name, value]) => [
		name,
		value,
	]),
)
const variant = (name: string | undefined): SkinVariant => (name === 'Slim' ? 'SLIM' : 'CLASSIC')
const defaults = defaultSkins
	.split(/\bSkin \{/)
	.slice(1)
	.flatMap((block): ReadonlyArray<Skin> => {
		const text = (pattern: RegExp) => pattern.exec(block)?.[1]
		const texture = text(/"(data:image\/png;base64,[^"]+)"/)
		const textureKey = text(/texture_key: Arc::from\(\s*"([^"]+)"/)
		if (texture === undefined || textureKey === undefined) return []
		return [
			{
				textureKey,
				texture,
				name: text(/name: Some\(Arc::from\(\s*"([^"]+)"/) ?? null,
				section: constants.get(text(/section: Some\(Arc::from\(\s*(\w+)/)) ?? null,
				variant: variant(text(/MinecraftSkinVariant::(\w+)/)),
				capeId: null,
				source: 'default',
				isEquipped: false,
			},
		]
	})
const own = (name: string, over: Partial<Skin> = {}): ReadonlyArray<Skin> =>
	defaults
		.filter((skin) => skin.name === name)
		.slice(0, 1)
		.map((skin) => ({ ...skin, name: null, section: null, source: 'custom', ...over }))
const skins = [...own('Steve', { isEquipped: true }), ...own('Zuri'), ...own('Alex'), ...defaults]

const bytes = (dataUrl: string) =>
	Uint8Array.from(atob(dataUrl.split('base64,')[1] ?? ''), (char) => char.charCodeAt(0))

const desktop: World['desktop'] = {
	WatchMinecraftAccounts: () => still(players),
	WatchAccounts: () =>
		still({
			signedIn: { userId: 'me', token: 'made-up' },
			saved: ['me', 'second', 'third'],
		}),
	CheckMinecraftReachable: () => Effect.void,
	WatchSkins: () => still(skins),
	WatchCapes: () => still([]),
	RenderSkinPreview: ({ skin }) => Effect.succeed(bytes(skin.texture)),
	NormalizeSkinTexture: ({ url }) => Effect.succeed(bytes(url ?? '')),
	TakeOpenRequest: () => Effect.succeed(true),
	SignIn: () => Effect.never,
	SignInToMinecraft: () => Effect.never,
	SwitchAccount: () => Effect.never,
}
const backend: World['backend'] = {
	GetUsers: ({ ids }) => Effect.succeed(users.filter(({ id }) => ids.includes(id))),
}

const appWorld = (over: Fields = {}): World => ({
	...world({ ...over, desktop: { ...desktop, ...over.desktop } }),
	backend,
})
const app = (at: string, over: Fields = {}): State => ({ at, world: appWorld(over) })

const checklist = (over: Partial<Onboarding>): World['desktop'] => ({
	WatchOnboarding: () =>
		still({
			createdInstance: false,
			signedIntoMinecraft: false,
			showChecklist: true,
			...over,
		}),
})
const noFriends: World['desktop'] = {
	WatchFriends: () =>
		still({ userId: null, friends: [], blocked: [], connection: 'offline' as const }),
}
const nobody: Fields = {
	account: { _tag: 'SignedOut' },
	desktop: {
		...noFriends,
		WatchAccounts: () => still({ signedIn: null, saved: [] }),
		WatchMinecraftAccounts: () => still([]),
		WatchSkins: () =>
			still(
				defaults
					.filter(({ section }) => section !== 'Modrinth Pride')
					.map((skin) => ({
						...skin,
						isEquipped: skin.name === 'Steve' && skin.variant === 'CLASSIC',
					})),
			),
	},
}
/** Signed out of Amberite, with Minecraft accounts in the launcher. */
const onlyPlayers: Fields = {
	account: { _tag: 'SignedOut' },
	desktop: { ...noFriends, WatchAccounts: () => still({ signedIn: null, saved: [] }) },
}

const opened = (request: OpenRequest): World['desktop'] => ({
	WatchOpenRequests: () => still([{ id: 1, request }]),
})
const inviteLink = opened({ _tag: 'AcceptInvite', inviteId: 'aBcD1234' })
const sharePreview = (files: ReadonlyArray<string>): World['engine'] => ({
	GetSharedInstanceInvitePreview: () =>
		Effect.succeed({
			sharedInstanceId: 'share',
			inviter: { id: 'steve', name: 'steve', avatar: null },
			managerId: 'steve',
			serverManagerName: null,
			serverManagerIconUrl: null,
			instanceIconUrl: null,
			instanceIconConfig: null,
			preview: {
				sharedInstanceId: 'share',
				version: 1,
				name: 'Weekend adventure',
				iconUrl: null,
				gameVersion: '1.21.1',
				loader: 'fabric',
				modCount: 12,
				externalFileCount: files.length,
				modpackVersionId: null,
				contentVersionIds: [],
				externalFiles: files.map((fileName) => ({ fileName, fileType: 'mod' })),
				removedFiles: [],
			},
		}),
})
const invitation: Notification = {
	id: 'invitation',
	userId: 'me',
	read: false,
	created: '2026-12-24T12:00:00Z',
	body: {
		type: 'shared_instance_invite',
		shared_instance_id: 'share',
		shared_instance_name: 'Weekend adventure',
		invited_by: 'steve',
		invited_by_username: 'steve',
	},
	name: '',
	text: '',
	link: '',
	actions: [],
}

/** Each state of signing in, accounts, skins and joining a share, by its name in `states.html`. */
export const ACCOUNT_STATES: Readonly<Record<string, State>> = {
	account: app('/'),
	'account-first-start': app('/', {
		...nobody,
		desktop: { ...nobody.desktop, ...checklist({}) },
	}),
	'account-one-step-left': app('/', {
		...nobody,
		desktop: { ...nobody.desktop, ...checklist({ createdInstance: true }) },
	}),
	'account-signed-out': app('/', onlyPlayers),
	'account-unreachable': app('/', { account: { _tag: 'Unreachable', userId: 'me' } }),
	'account-sign-in-fails': app('/', {
		...onlyPlayers,
		desktop: {
			...onlyPlayers.desktop,
			SignInToMinecraft: () => Effect.die('A made-up failure'),
		},
	}),

	skins: app('/skins'),
	'skins-signed-out': app('/skins', nobody),
	'skins-loading': app('/skins', { desktop: { WatchSkins: () => Stream.never } }),

	'invite-toast': app('/', { desktop: { WatchNotifications: () => still([invitation]) } }),
	'invite-link': app('/', { desktop: inviteLink, engine: sharePreview([]) }),
	'invite-link-files': app('/', {
		desktop: inviteLink,
		engine: sharePreview(['homemade.jar', 'another-one.jar']),
	}),
	'invite-link-installed': app('/', {
		survival: survival({ sharedInstance: shared() }),
		desktop: inviteLink,
		engine: sharePreview([]),
	}),
	'invite-link-signed-out': app('/', {
		...onlyPlayers,
		desktop: { ...onlyPlayers.desktop, ...inviteLink },
	}),
	'share-invite': page(
		{
			engine: {
				CreateSharedInstanceInviteLink: ({ maxUses }) =>
					Effect.succeed({
						inviteId: 'aBcD1234',
						expiresAt: DateTime.add(DateTime.nowUnsafe(), { days: 7 }),
						maxUses: maxUses ?? 10,
					}),
			},
		},
		'/share',
	),
	unlink: page({
		survival: survival({ sharedInstance: shared({ role: 'member', managerId: 'steve' }) }),
	}),
	relink: page({
		engine: {
			GetSharedInstanceRelinkPreview: () =>
				Effect.succeed({
					sharedInstanceId: 'share',
					name: 'Weekend adventure',
					iconUrl: null,
					version: 3,
					gameVersion: '1.20.1',
					loader: 'fabric',
					gameVersionMismatch: true,
					loaderMismatch: false,
					blocker: null,
				}),
		},
	}),
	'relink-blocked': page({
		engine: {
			GetSharedInstanceRelinkPreview: () =>
				Effect.succeed({
					sharedInstanceId: 'share',
					name: 'Weekend adventure',
					iconUrl: null,
					version: 3,
					gameVersion: '1.21.1',
					loader: 'fabric',
					gameVersionMismatch: false,
					loaderMismatch: false,
					blocker: { type: 'not_owner' },
				}),
		},
	}),
}
