import { SharedInstanceSummary, ShareStorage } from '@amberite/contracts/backend'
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
	ProjectType,
	SessionEnded,
	SharedInstanceHistoryEntry,
	SharedInstanceInstallPreview,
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
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Query } from 'effect/ui'

import { Backend } from '../backend.ts'
import { Cores } from '../core.ts'
import { Engine } from '../engine.ts'
import { engineAt, feedKeys, Where } from '../instances.ts'
import { Modrinth } from '../modrinth.ts'
import { Session } from '../session.ts'
import { ManagedContentItem } from './content/InstanceContent.ts'

/** A share the account can install, and whether it owns it. */
export const AccessibleShare = Schema.Struct({
	...SharedInstanceSummary.fields,
	owned: Schema.Boolean,
})
export type AccessibleShare = typeof AccessibleShare.Type

/**
 * Every share the account can install, on this machine already or not; none while signed out or
 * the backend cannot be reached, when none could be installed. Nothing pushes a change made
 * elsewhere, so a command that changes them invalidates this, and reopening the list asks again.
 */
export class AccessibleShares extends Query.StreamService<AccessibleShares>()(
	'sharing/AccessibleShares',
	{ success: Schema.Array(AccessibleShare), idleTimeToLive: '30 seconds' },
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const backend = yield* Backend
			const { signedIn } = yield* Session
			return () =>
				SubscriptionRef.changes(signedIn).pipe(
					Stream.switchMap((account) =>
						account === null
							? Stream.succeed([])
							: Stream.fromEffect(
									backend.ListSharedInstances().pipe(
										Effect.map((shares) =>
											shares.map((share) => ({
												...share,
												owned: share.ownerId === account.userId,
											})),
										),
										// Failing would close the stream, which then misses the next sign-in or sign-out.
										Effect.catch((error) =>
											Effect.as(Effect.logWarning('Could not list the shares', error), []),
										),
									),
								),
					),
				)
		}),
	)
}

/**
 * How the user reached a share: an invite link, the owner's invite in their notifications, or the
 * list of shares they joined before.
 */
export const JoinSource = Schema.TaggedUnion({
	Link: { inviteId: Schema.String },
	Pending: {
		sharedInstanceId: Schema.String,
		name: Schema.String,
		managerId: Schema.NullOr(Schema.String),
		icon: Schema.NullOr(Schema.String),
		iconConfig: Schema.NullOr(IconConfig),
	},
	Joined: { share: AccessibleShare },
})
export type JoinSource = typeof JoinSource.Type

/** What joining a share would install, and the instance that follows it already, if any. */
export const JoinPreview = Schema.Struct({
	sharedInstanceId: Schema.String,
	name: Schema.String,
	gameVersion: Schema.String,
	loader: ModLoader,
	iconUrl: Schema.NullOr(Schema.String),
	modCount: Schema.Number,
	contentVersionIds: Schema.Array(Schema.String),
	/** The files Modrinth doesn't know. */
	externalFiles: SharedInstanceInstallPreview.fields.externalFiles,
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
		// A kept one would miss that the share was installed since.
		idleTimeToLive: 0,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Engine, Backend]),
			([engine, backend]) =>
				({ source }) =>
					Effect.gen(function* () {
						const unknown = {
							inviter: null,
							managerId: null,
							serverManagerName: null,
							serverManagerIconUrl: null,
							instanceIconUrl: null,
							instanceIconConfig: null,
						}
						const preview = yield* JoinSource.match(source, {
							Link: ({ inviteId }) =>
								Effect.map(engine.GetSharedInstanceInvitePreview({ inviteId }), (invite) => ({
									...invite.preview,
									inviter: invite.inviter,
									managerId: invite.managerId,
									serverManagerName: invite.serverManagerName,
									serverManagerIconUrl: invite.serverManagerIconUrl,
									instanceIconUrl: invite.instanceIconUrl,
									instanceIconConfig: invite.instanceIconConfig,
								})),
							Pending: ({ sharedInstanceId, name, managerId, icon, iconConfig }) =>
								Effect.map(
									engine.GetSharedInstanceInstallPreview({ sharedInstanceId, name }),
									(install) => ({
										...install,
										...unknown,
										managerId,
										instanceIconUrl: icon,
										instanceIconConfig: iconConfig,
									}),
								),
							Joined: ({ share }) =>
								Effect.map(
									Effect.all(
										[
											engine.GetSharedInstanceInstallPreview({
												sharedInstanceId: share.id,
												name: share.name,
											}),
											share.owned
												? Effect.succeed([])
												: backend
														.GetUsers({ ids: [share.ownerId] })
														.pipe(Effect.orElseSucceed(() => [])),
										],
										{ concurrency: 2 },
									),
									([install, [owner]]) => ({
										...install,
										...unknown,
										inviter:
											owner === undefined
												? null
												: { name: owner.username, avatar: owner.avatarUrl ?? null },
										// The engine installs a share with no manager as its owner's own.
										managerId: share.owned ? null : share.ownerId,
										instanceIconUrl: share.icon,
										instanceIconConfig: share.iconConfig,
									}),
								),
						})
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
							iconUrl: preview.iconUrl,
							modCount: preview.modCount,
							contentVersionIds: preview.contentVersionIds,
							externalFiles: preview.externalFiles,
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

const isProjectType = Schema.is(ProjectType)

/** What a share or modpack holds, named from Modrinth, for someone who has not installed it. */
export class NotInstalledContent extends Query.Service<NotInstalledContent>()(
	'sharing/NotInstalledContent',
	{
		args: {
			versionIds: JoinPreview.fields.contentVersionIds,
			externalFiles: JoinPreview.fields.externalFiles,
		},
		success: Schema.Array(ManagedContentItem),
		error: Schema.String,
		staleTime: '5 minutes',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ versionIds, externalFiles }) =>
					Effect.gen(function* () {
						const known = yield* Effect.forEach(
							new Set(versionIds),
							(id) =>
								Effect.gen(function* () {
									const version = yield* modrinth.getVersion(id)
									const project = yield* modrinth
										.getProject(version.projectId)
										.pipe(Effect.catchTags({ ProjectNotFound: () => Effect.succeed(null) }))
									const type =
										project?.projectType === 'shader' ? 'shaderpack' : project?.projectType
									return [
										{
											id,
											file_name: version.files[0]?.filename ?? project?.title ?? version.name,
											project_type: isProjectType(type) ? type : ('mod' as const),
											enabled: true,
											project: {
												id: version.projectId,
												title: project?.title ?? version.name,
												icon_url: project?.iconUrl ?? null,
											},
											version: { id, version_number: version.versionNumber },
											owner: null,
											embedded_metadata: null,
										},
									]
								}).pipe(Effect.catchTags({ VersionNotFound: () => Effect.succeed([]) })),
							{ concurrency: 'unbounded' },
						)
						return [
							...externalFiles.map(({ fileName, fileType }) => ({
								id: `external:${fileType}:${fileName}`,
								file_name: fileName,
								project_type: isProjectType(fileType) ? fileType : ('mod' as const),
								enabled: true,
								project: null,
								version: null,
								owner: null,
								embedded_metadata: null,
							})),
							...known.flat(),
						]
					}).pipe(Effect.mapError((error) => error.message)),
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
	{ success: ShareStorage, error: Schema.String, staleTime: '30 seconds' },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) => () => backend.GetShareStorage().pipe(Effect.mapError((error) => error.message)),
		),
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
	args: { where: Where, instanceId: Schema.String },
	reactivityKeys: ({ where }) => feedKeys(where),
	success: Schema.NullOr(SharedInstancePublishPreview),
	error: ShareError,
	staleTime: '0 millis',
	// A kept one would miss what changed since, which a push then leaves out.
	idleTimeToLive: 0,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where, instanceId }) =>
					Effect.scoped(
						Effect.flatMap(engineAt(where), (engine) =>
							engine.GetSharedInstancePublishPreview({ instanceId }),
						),
					).pipe(Effect.catchTags({ RpcClientError: Effect.die }), Effect.provideContext(context)),
		),
	)
}

/** Whether someone other than its owner installed a share once. */
export class ShareInstalledOnce extends Query.Service<ShareInstalledOnce>()(
	'sharing/ShareInstalledOnce',
	{ args: { sharedInstanceId: Schema.String }, success: Schema.Boolean, staleTime: '1 minute' },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) =>
				({ sharedInstanceId }) =>
					backend.GetSharedInstance({ id: sharedInstanceId }).pipe(
						Effect.map((share) => share.installedOnce),
						Effect.catch((error) =>
							Effect.as(Effect.logWarning('Could not read the share', error), false),
						),
					),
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
	reactivityKeys: ({ where }) => feedKeys(where),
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
