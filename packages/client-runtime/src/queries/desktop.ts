import { Accounts, MinecraftAccount } from '@amberite/contracts/accounts'
import { User } from '@amberite/contracts/backend'
import { AccountState } from '@amberite/contracts/desktop'
import { AppDirectory, AppInfo, AppUpdate, Onboarding } from '@amberite/contracts/host'
import { ClientSettings, SharedSettings } from '@amberite/contracts/settings'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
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

/**
 * The signed-in account as the backend keeps it: its profile, linked Minecraft
 * accounts, preferences, Cores and shares.
 */
export class WatchAccount extends Query.StreamService<WatchAccount>()('accounts/WatchAccount', {
	args: {},
	success: AccountState,
	error: Schema.instanceOf(RpcClientError.RpcClientError),
}) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.WatchAccount()),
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

/** The profiles of these accounts, in any order; one the backend no longer has is left out. */
export class GetUsers extends Query.Service<GetUsers>()('accounts/GetUsers', {
	args: { ids: Schema.Array(Schema.String) },
	success: Schema.Array(User),
	error: Schema.instanceOf(RpcClientError.RpcClientError),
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
		error: Schema.String,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.WatchSharedSettings().pipe(
					Stream.mapError((error) => error.message),
					// The desktop host has no typed failure for settings it could not read.
					Stream.catchDefect((defect) =>
						Stream.fail(defect instanceof Error ? defect.message : String(defect)),
					),
				),
		),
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
