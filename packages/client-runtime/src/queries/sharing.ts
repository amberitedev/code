import { ShareStorage } from '@amberite/contracts/backend'
import {
	BackendRefused,
	EngineError,
	Forbidden,
	IconConfig,
	Instance,
	InstanceNotFound,
	ModLoader,
	NotShareOwner,
	NotSignedIn,
	SessionEnded,
	SharedInstanceHistoryEntry,
	SharedInstanceInvite,
	SharedInstancePublishPreview,
	SharedInstanceUpdatePreview,
	SharedInstanceUnavailable,
	SharingUnavailable,
} from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Query } from 'effect/ui'

import { Backend } from '../backend.ts'
import { Cores } from '../core.ts'
import { Engine } from '../engine.ts'
import { Where } from '../instances.ts'

/** How the user reached a share: an invite link, or the owner's invite in their notifications. */
export const JoinSource = Schema.TaggedUnion({
	Link: { inviteId: Schema.String },
	Pending: { sharedInstanceId: Schema.String, name: Schema.String },
})
export type JoinSource = typeof JoinSource.Type

/** What joining a share would install, and the instance that follows it already, if any. */
export const JoinPreview = Schema.Struct({
	sharedInstanceId: Schema.String,
	name: Schema.String,
	gameVersion: Schema.String,
	loader: ModLoader,
	modCount: Schema.Number,
	inviter: Schema.NullOr(
		Schema.Struct({ name: Schema.String, avatar: Schema.NullOr(Schema.String) }),
	),
	managerId: Schema.NullOr(Schema.String),
	serverManagerName: Schema.NullOr(Schema.String),
	serverManagerIconUrl: Schema.NullOr(Schema.String),
	instanceIconUrl: Schema.NullOr(Schema.String),
	instanceIconConfig: Schema.NullOr(IconConfig),
	installed: Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String })),
})
export type JoinPreview = typeof JoinPreview.Type

/** The share a `JoinSource` leads to, read through this machine's engine. */
export class ShareJoinPreview extends Query.Service<ShareJoinPreview>()(
	'sharing/ShareJoinPreview',
	{
		args: { source: JoinSource },
		success: JoinPreview,
		error: EngineError,
		staleTime: '0 millis',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ source }) =>
					Effect.gen(function* () {
						const preview =
							source._tag === 'Link'
								? yield* Effect.map(
										engine.GetSharedInstanceInvitePreview({ inviteId: source.inviteId }),
										(invite) => ({
											...invite.preview,
											inviter: invite.inviter,
											managerId: invite.managerId,
											serverManagerName: invite.serverManagerName,
											serverManagerIconUrl: invite.serverManagerIconUrl,
											instanceIconUrl: invite.instanceIconUrl,
											instanceIconConfig: invite.instanceIconConfig,
										}),
									)
								: {
										...(yield* engine.GetSharedInstanceInstallPreview({
											sharedInstanceId: source.sharedInstanceId,
											name: source.name,
										})),
										inviter: null,
										managerId: null,
										serverManagerName: null,
										serverManagerIconUrl: null,
										instanceIconUrl: null,
										instanceIconConfig: null,
									}
						const instances = yield* Stream.runHead(engine.WatchInstances()).pipe(
							Effect.map(Option.getOrElse(() => [])),
							Effect.orDie,
						)
						const installed = instances.find(
							(instance) => instance.sharedInstance?.id === preview.sharedInstanceId,
						)
						return {
							sharedInstanceId: preview.sharedInstanceId,
							name: preview.name,
							gameVersion: preview.gameVersion,
							loader: preview.loader,
							modCount: preview.modCount,
							inviter: preview.inviter && {
								name: preview.inviter.name,
								avatar: preview.inviter.avatar,
							},
							managerId: preview.managerId,
							serverManagerName: preview.serverManagerName,
							serverManagerIconUrl: preview.serverManagerIconUrl,
							instanceIconUrl: preview.instanceIconUrl,
							instanceIconConfig: preview.instanceIconConfig,
							installed: installed ? { id: installed.id, name: installed.name } : null,
						}
					}).pipe(Effect.catchTags({ RpcClientError: Effect.die })),
		),
	)
}

/** What the Share tab's calls fail with: the user's own state, or the backend's. */
export const ShareError = Schema.Union([
	SessionEnded,
	Forbidden,
	InstanceNotFound,
	NotSignedIn,
	SharingUnavailable,
	SharedInstanceUnavailable,
	BackendRefused,
	NotShareOwner,
])

/** One instance of this machine, live. `null` once it is gone. */
export class WatchInstance extends Query.StreamService<WatchInstance>()('sharing/WatchInstance', {
	args: { instanceId: Schema.String },
	success: Schema.NullOr(Instance),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine.WatchInstances().pipe(
						Stream.map((instances) => instances.find((each) => each.id === instanceId) ?? null),
						Stream.changes,
						Stream.orDie,
					),
		),
	)
}

/** The account's share storage: its allowance, and the shares it owns with the Cores holding each. */
export class AccountShareStorage extends Query.Service<AccountShareStorage>()(
	'sharing/AccountShareStorage',
	{ success: ShareStorage, staleTime: '30 seconds' },
) {
	static readonly layer = this.toLayer(
		Effect.map(Backend, (backend) => () => backend.GetShareStorage().pipe(Effect.orDie)),
	)
}

/** The ids of the shares with an instance on this machine, live. */
export class InstalledShares extends Query.StreamService<InstalledShares>()(
	'sharing/InstalledShares',
	{
		success: Schema.Array(Schema.String),
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => () =>
				engine.WatchInstances().pipe(
					Stream.map((instances) => instances.flatMap((each) => each.sharedInstance?.id ?? [])),
					Stream.changesWith((a, b) => a.join() === b.join()),
					Stream.orDie,
				),
		),
	)
}

/** Someone a share reaches: a member, or a friend invited who has not joined yet. */
export const ShareMember = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
	avatarUrl: Schema.NullOr(Schema.String),
	/** Null while the invite is pending. */
	joinedAt: Schema.NullOr(Schema.String),
	lastPlayed: Schema.NullOr(Schema.String),
	/** How they came in: invited by name, or through an invite link. */
	method: Schema.Literals(['direct', 'link']),
})
export type ShareMember = typeof ShareMember.Type

/** The people an instance's share reaches, with their names from the backend's public profiles, live. */
export class ShareMembers extends Query.StreamService<ShareMembers>()('sharing/ShareMembers', {
	args: { instanceId: Schema.String },
	success: Schema.Array(ShareMember),
	error: ShareError,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Engine, Backend]),
			([engine, backend]) =>
				({ instanceId }) =>
					engine.WatchSharedInstanceUsers({ instanceId }).pipe(
						Stream.catchTags({ RpcClientError: Stream.die }),
						Stream.mapEffect(({ users }) =>
							users.length === 0
								? Effect.succeed([])
								: backend.GetUsers({ ids: users.map((user) => user.id) }).pipe(
										Effect.orElseSucceed(() => []),
										Effect.map((profiles) =>
											users.map((user) => {
												const profile = profiles.find((each) => each.id === user.id)
												return {
													id: user.id,
													username: profile?.username ?? user.id,
													avatarUrl: profile?.avatarUrl ?? null,
													joinedAt: user.joinedAt,
													lastPlayed: user.lastPlayed,
													method:
														user.joinType === 'link' ? ('link' as const) : ('direct' as const),
												}
											}),
										),
									),
						),
					),
		),
	)
}

/** The owner's invite links that still work, live, as joining through one uses it up. */
export class ShareInviteLinks extends Query.StreamService<ShareInviteLinks>()(
	'sharing/ShareInviteLinks',
	{
		args: { instanceId: Schema.String },
		success: Schema.Array(SharedInstanceInvite),
		error: ShareError,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine
						.WatchSharedInstanceInvites({ instanceId })
						.pipe(Stream.catchTags({ RpcClientError: Stream.die })),
		),
	)
}

/** What publishing the instance now would change for its members. `null` when it has no share. */
export class PublishPreview extends Query.Service<PublishPreview>()('sharing/PublishPreview', {
	args: { instanceId: Schema.String },
	success: Schema.NullOr(SharedInstancePublishPreview),
	error: ShareError,
	staleTime: '0 millis',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine
						.GetSharedInstancePublishPreview({ instanceId })
						.pipe(Effect.catchTags({ RpcClientError: Effect.die })),
		),
	)
}

/**
 * What updating a member's instance to its share's latest version would change, live, so a push
 * shows at once. `null` without a share.
 */
export class ShareUpdatePreview extends Query.StreamService<ShareUpdatePreview>()(
	'sharing/ShareUpdatePreview',
	{
		args: { instanceId: Schema.String },
		success: Schema.NullOr(SharedInstanceUpdatePreview),
		error: EngineError,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine
						.WatchSharedInstanceUpdatePreview({ instanceId })
						.pipe(Stream.catchTags({ RpcClientError: Stream.die })),
		),
	)
}

/**
 * The versions an owner's instance pushed, newest first, on this machine or one of the Cores, live.
 */
export class ShareHistory extends Query.StreamService<ShareHistory>()('sharing/ShareHistory', {
	args: { where: Where, instanceId: Schema.String },
	success: Schema.Array(SharedInstanceHistoryEntry),
	error: EngineError,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Engine, Cores]),
			([engine, cores]) =>
				({ where, instanceId }) =>
					(where._tag === 'Local'
						? engine.WatchSharedInstanceHistory({ instanceId })
						: Stream.unwrap(
								Effect.map(cores.client(where.coreId), (core) =>
									core.WatchSharedInstanceHistory({ instanceId }),
								),
							)
					).pipe(Stream.catchTags({ RpcClientError: Stream.die })),
		),
	)
}
