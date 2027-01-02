import { SharedInstanceSummary, ShareStorage } from '@amberite/contracts/backend'
import type { AccountState } from '@amberite/contracts/desktop'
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
import * as Predicate from 'effect/Predicate'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import * as Struct from 'effect/Struct'
import { RpcClientError } from 'effect/rpc'
import { Query } from 'effect/ui'

import { Backend } from '../backend.ts'
import { current } from '../calls.ts'
import { Cores } from '../core.ts'
import { Desktop } from '../desktop.ts'
import { Engine } from '../engine.ts'
import { engineAt, feedKeys, Where } from '../instances.ts'
import { Modrinth } from '../modrinth.ts'
import { ManagedContentItem } from './content/InstanceContent.ts'

/** Starts one of this machine's feeds again when its connection is lost. Its other errors stay. */
const reconnecting = <A, E, R>(feed: Stream.Stream<A, E, R>) =>
	Stream.retry(
		feed,
		Schedule.spaced('2 seconds').pipe(
			Schedule.while(({ input }: { readonly input: E }) =>
				Predicate.isTagged(input, 'RpcClientError'),
			),
		),
	)

/** What reading about a share fails with. */
const ReadError = Schema.Union([EngineError, RpcClientError.RpcClientError])

/** A share the account can install, and whether it owns it. */
export const AccessibleShare = Schema.Struct({
	...SharedInstanceSummary.fields,
	owned: Schema.Boolean,
})
export type AccessibleShare = typeof AccessibleShare.Type

/** What installing a share the account is in already takes to know of it. */
export const JoinedShare = AccessibleShare.mapFields(
	Struct.pick(['id', 'name', 'icon', 'iconConfig', 'ownerId', 'owned']),
)
export type JoinedShare = typeof JoinedShare.Type

/** Every share `account` can install. */
export const accessibleShares = (account: AccountState): ReadonlyArray<AccessibleShare> =>
	account._tag === 'Known'
		? account.shares.map((share) => ({ ...share, owned: share.ownerId === account.user.id }))
		: []

/**
 * Every share the account can install, on this machine already or not, live; none while signed out
 * or the backend was not reached yet, when none could be installed.
 */
export class AccessibleShares extends Query.StreamService<AccessibleShares>()(
	'sharing/AccessibleShares',
	{ success: Schema.Array(AccessibleShare) },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop
					.WatchAccount()
					.pipe(
						Stream.map(accessibleShares),
						Stream.changes,
						Stream.retry(Schedule.spaced('2 seconds')),
						Stream.orDie,
					),
		),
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
	Joined: { share: JoinedShare },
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
		error: ReadError,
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
												: {
														name: owner.displayName ?? owner.username,
														avatar: owner.avatarUrl ?? null,
													},
										// The engine installs a share with no manager as its owner's own.
										managerId: share.owned ? null : share.ownerId,
										instanceIconUrl: share.icon,
										instanceIconConfig: share.iconConfig,
									}),
								),
						})
						const instances = yield* current(engine.WatchInstances()).pipe(
							Effect.map(Option.getOrElse(() => [])),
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
					}),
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
	RpcClientError.RpcClientError,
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
						Stream.retry(Schedule.spaced('2 seconds')),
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
					Stream.retry(Schedule.spaced('2 seconds')),
					Stream.orDie,
				),
		),
	)
}

/** Someone a share reaches: a member, or a friend invited who has not joined yet. */
export const ShareMember = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
	displayName: Schema.NullOr(Schema.String),
	avatarUrl: Schema.NullOr(Schema.String),
	/** Null while the invite is pending. */
	joinedAt: Schema.NullOr(Schema.String),
	lastPlayed: Schema.NullOr(Schema.String),
	/** How they came in: invited by name, or through an invite link. */
	method: Schema.Literals(['direct', 'link']),
})
export type ShareMember = typeof ShareMember.Type

/** The people an instance's share reaches, live. */
export class ShareMembers extends Query.StreamService<ShareMembers>()('sharing/ShareMembers', {
	args: { instanceId: Schema.String },
	success: Schema.Array(ShareMember),
	error: ShareError,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine.WatchSharedInstanceUsers({ instanceId }).pipe(
						reconnecting,
						Stream.map(({ users }) =>
							users.map((user) => ({
								id: user.id,
								username: user.username,
								displayName: user.displayName,
								avatarUrl: user.avatarUrl,
								joinedAt: user.joinedAt,
								lastPlayed: user.lastPlayed,
								method: user.joinType === 'link' ? ('link' as const) : ('direct' as const),
							})),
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
					engine.WatchSharedInstanceInvites({ instanceId }).pipe(reconnecting),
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
					).pipe(Effect.provideContext(context)),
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
		error: ReadError,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine.WatchSharedInstanceUpdatePreview({ instanceId }).pipe(reconnecting),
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
	error: ReadError,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where, instanceId }) =>
					Stream.unwrap(
						Effect.map(engineAt(where), (engine) =>
							engine.WatchSharedInstanceHistory({ instanceId }),
						),
					).pipe(
						// A Core's starts again through its `reactivityKeys`, and says meanwhile that it is off.
						(feed) => (where._tag === 'Local' ? reconnecting(feed) : feed),
						Stream.provideContext(context),
					),
		),
	)
}
