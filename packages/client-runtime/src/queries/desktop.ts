import { Accounts, MinecraftAccount } from '@amberite/contracts/accounts'
import {
	AccountLocked,
	InvalidCredentials,
	LinkedMinecraftAccount,
	User,
} from '@amberite/contracts/backend'
import { AppDirectory, AppInfo, AppUpdate, Onboarding } from '@amberite/contracts/host'
import { ClientSettings, SharedSettings } from '@amberite/contracts/settings'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { RpcClientError } from 'effect/rpc'
import { Query } from 'effect/ui'

import { Backend } from '../backend.ts'
import { Desktop } from '../desktop.ts'

/** Who is signed in to the App, and the other accounts it keeps. The desktop host holds them. */
export class WatchAccounts extends Query.StreamService<WatchAccounts>()('accounts/WatchAccounts', {
	args: {},
	success: Accounts,
	error: Schema.instanceOf(RpcClientError.RpcClientError),
}) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.WatchAccounts()),
	)
}

/** The Minecraft accounts the App plays as, the active one marked. */
export class WatchMinecraftAccounts extends Query.StreamService<WatchMinecraftAccounts>()(
	'accounts/WatchMinecraftAccounts',
	{
		args: {},
		success: Schema.Array(MinecraftAccount),
		error: Schema.instanceOf(RpcClientError.RpcClientError),
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.WatchMinecraftAccounts()),
	)
}

/** Every profile read; a change to the signed-in account's own profile invalidates it. */
export const UsersTag = Query.Tag('accounts/users')

/** The profiles of these accounts, in any order; one the backend no longer has is left out. */
export class GetUsers extends Query.Service<GetUsers>()('accounts/GetUsers', {
	args: { ids: Schema.Array(Schema.String) },
	success: Schema.Array(User),
	error: Schema.instanceOf(RpcClientError.RpcClientError),
	tags: [UsersTag],
	staleTime: '5 minutes',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) =>
				({ ids }) =>
					ids.length === 0 ? Effect.succeed([]) : backend.GetUsers({ ids }),
		),
	)
}

/** Every read of the linked Minecraft accounts; linking, unlinking and a new main one invalidate it. */
export const LinkedAccountsTag = Query.Tag('accounts/linked-minecraft')

/** The Minecraft accounts linked to the signed-in Amberite account, the main one first. */
export class LinkedMinecraftAccounts extends Query.Service<LinkedMinecraftAccounts>()(
	'accounts/LinkedMinecraftAccounts',
	{
		/** The signed-in account, so another one never shows this one's. */
		args: { userId: Schema.String },
		success: Schema.Array(LinkedMinecraftAccount),
		error: Schema.Union([
			InvalidCredentials,
			AccountLocked,
			Schema.instanceOf(RpcClientError.RpcClientError),
		]),
		tags: [LinkedAccountsTag],
		staleTime: '5 minutes',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Backend, (backend) => () => backend.ListMinecraftAccounts()),
	)
}

/** Whether an update of the App is out, and how far its download is. */
export class WatchAppUpdate extends Query.StreamService<WatchAppUpdate>()('app/WatchAppUpdate', {
	args: {},
	success: AppUpdate,
	error: Schema.instanceOf(RpcClientError.RpcClientError),
}) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.WatchAppUpdate()),
	)
}

/** The onboarding checklist: what a new user has done, and whether it still shows. */
export class WatchOnboarding extends Query.StreamService<WatchOnboarding>()('app/WatchOnboarding', {
	args: {},
	success: Onboarding,
	error: Schema.instanceOf(RpcClientError.RpcClientError),
}) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.WatchOnboarding()),
	)
}

/** The App's own settings: its look, its behavior and the game window. */
export class WatchClientSettings extends Query.StreamService<WatchClientSettings>()(
	'settings/WatchClientSettings',
	{
		args: {},
		success: ClientSettings,
		error: Schema.instanceOf(RpcClientError.RpcClientError),
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.WatchClientSettings()),
	)
}

/** How every launch starts, unless an instance says otherwise. */
export class WatchSharedSettings extends Query.StreamService<WatchSharedSettings>()(
	'settings/WatchSharedSettings',
	{
		args: {},
		success: SharedSettings,
		error: Schema.instanceOf(RpcClientError.RpcClientError),
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.WatchSharedSettings()),
	)
}

/** The App's version and the computer it runs on. */
export class GetAppInfo extends Query.Service<GetAppInfo>()('app/GetAppInfo', {
	args: {},
	success: AppInfo,
	error: Schema.instanceOf(RpcClientError.RpcClientError),
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(Effect.map(Desktop, (desktop) => () => desktop.GetAppInfo()))
}

/** Where the App's data folder is, and where a pending move takes it. */
export class WatchAppDirectory extends Query.StreamService<WatchAppDirectory>()(
	'app/WatchAppDirectory',
	{
		args: {},
		success: AppDirectory,
		error: Schema.instanceOf(RpcClientError.RpcClientError),
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.WatchAppDirectory()),
	)
}
