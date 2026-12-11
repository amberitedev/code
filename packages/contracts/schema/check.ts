// Proves the schemas match the TypeScript ts-rs writes from the Rust contracts, so the two cannot
// drift. A mismatch fails the typecheck with the names that differ. `check.test.ts` keeps the lists
// below complete and compares the values types cannot carry.

import type { Rpc, RpcGroup } from 'effect/rpc'

import type * as generatedProtocol from '../ts/protocol'
import type * as generatedBackend from '../ts/backend'
import type * as generatedCore from '../ts/core'
import type * as generatedEngine from '../ts/engine'
import type * as generatedApp from '../ts/app'
import type * as protocol from './protocol'
import type * as backend from './backend'
import type * as core from './core'
import type * as engine from './engine'
import type * as app from './app'

import type { Wire } from './endpoint'

/**
 * `T` in one canonical shape: every level readonly, intersections flattened, and every key
 * required with an optional one's value tagged, so a missing optional key cannot pass as assignable.
 * Either side's `JsonValue` becomes one name, since it recurses. `Wire` follows serde, which reads
 * a missing `Option` as null: there a nullable key counts as required whether or not it may be
 * left out.
 */
type Normalize<T, Wire = false> = [T] extends [engine.JsonValue]
	? [generatedEngine.JsonValue] extends [T]
		? 'JsonValue'
		: NormalizeEach<T, Wire>
	: NormalizeEach<T, Wire>

type NormalizeEach<T, Wire> = T extends Blob | Response | Uint8Array
	? T
	: T extends readonly unknown[]
		? { readonly [K in keyof T]: Normalize<T[K], Wire> }
		: T extends object
			? {
					readonly [K in keyof T]-?: {} extends Pick<T, K>
						? [Wire, null] extends [true, T[K]]
							? Normalize<T[K], Wire>
							: ['optional', Normalize<T[K], Wire>]
						: Normalize<T[K], Wire>
				}
			: T

/** Each side assignable to the other, once canonical. */
type Same<A, B, Wire = false> = [Normalize<A, Wire>] extends [Normalize<B, Wire>]
	? [Normalize<B, Wire>] extends [Normalize<A, Wire>]
		? true
		: false
	: false

/** Each name in `Pairs` whose generated type differs from its schema's, decoded or encoded. */
type WrongTypes<Pairs> = {
	[K in keyof Pairs]: Pairs[K] extends [infer G, infer S extends Wire]
		? [Same<G, S['Type']>, Same<G, S['Encoded'], true>] extends [true, true]
			? never
			: K
		: K
}[keyof Pairs]

type RouteTypes<E> = E extends { readonly _types?: infer T } ? NonNullable<T> : never

/** Each constant or route group of `Generated` that `Written` lacks or disagrees with. */
type WrongValues<Generated, Written> = {
	[K in keyof Generated]: K extends keyof Written
		? Generated[K] extends Record<string, { readonly _types?: unknown }>
			? WrongRoutes<Generated[K], Written[K]> extends never
				? never
				: `${K & string}.${WrongRoutes<Generated[K], Written[K]> & string}`
			: Same<Generated[K], Written[K]> extends true
				? never
				: K
		: K
}[keyof Generated]

type WrongRoutes<Generated, Written> = {
	[K in keyof Generated | keyof Written]: K extends keyof Generated & keyof Written
		? Same<RouteTypes<Generated[K]>, RouteTypes<Written[K]>> extends true
			? never
			: K
		: K
}[keyof Generated | keyof Written]

type None<T extends never> = T

export type ProtocolTypes = None<
	WrongTypes<{
		Method: [generatedProtocol.Method, typeof protocol.Method]
		Auth: [generatedProtocol.Auth, typeof protocol.Auth]
		BodyKind: [generatedProtocol.BodyKind, typeof protocol.BodyKind]
		ApiError: [generatedProtocol.ApiError, typeof protocol.ApiError]
		ErrorCode: [generatedProtocol.ErrorCode, typeof protocol.ErrorCode]
		Hash: [generatedProtocol.Hash, typeof protocol.Hash]
		ModLoader: [generatedProtocol.ModLoader, typeof protocol.ModLoader]
		ReleaseChannel: [generatedProtocol.ReleaseChannel, typeof protocol.ReleaseChannel]
		StoreUsage: [generatedProtocol.StoreUsage, typeof protocol.StoreUsage]
		TicketKind: [generatedProtocol.TicketKind, typeof protocol.TicketKind]
		SessionTicket: [generatedProtocol.SessionTicket, typeof protocol.SessionTicket]
		StoreTicket: [generatedProtocol.StoreTicket, typeof protocol.StoreTicket]
		FetchTicket: [generatedProtocol.FetchTicket, typeof protocol.FetchTicket]
		PullTicket: [generatedProtocol.PullTicket, typeof protocol.PullTicket]
		Audience: [generatedProtocol.Audience, typeof protocol.Audience]
		PullSource: [generatedProtocol.PullSource, typeof protocol.PullSource]
		StoreHost: [generatedProtocol.StoreHost, typeof protocol.StoreHost]
		PublicKeys: [generatedProtocol.PublicKeys, typeof protocol.PublicKeys]
		PublicKey: [generatedProtocol.PublicKey, typeof protocol.PublicKey]
	}>
>
export type ProtocolValues = None<WrongValues<typeof generatedProtocol, typeof protocol>>

export type BackendTypes = None<
	WrongTypes<{
		NewSignInCode: [generatedBackend.NewSignInCode, typeof backend.NewSignInCode]
		SignInCode: [generatedBackend.SignInCode, typeof backend.SignInCode]
		SignInStatus: [generatedBackend.SignInStatus, typeof backend.SignInStatus]
		CoreOwner: [generatedBackend.CoreOwner, typeof backend.CoreOwner]
		StateReport: [generatedBackend.StateReport, typeof backend.StateReport]
		StorageReport: [generatedBackend.StorageReport, typeof backend.StorageReport]
		HeldVersion: [generatedBackend.HeldVersion, typeof backend.HeldVersion]
		StorageAnswer: [generatedBackend.StorageAnswer, typeof backend.StorageAnswer]
		PullOrder: [generatedBackend.PullOrder, typeof backend.PullOrder]
		ForgottenServer: [generatedBackend.ForgottenServer, typeof backend.ForgottenServer]
		EnteredCode: [generatedBackend.EnteredCode, typeof backend.EnteredCode]
		PendingCore: [generatedBackend.PendingCore, typeof backend.PendingCore]
		ApprovedCore: [generatedBackend.ApprovedCore, typeof backend.ApprovedCore]
		ListedCore: [generatedBackend.ListedCore, typeof backend.ListedCore]
		CoreTicket: [generatedBackend.CoreTicket, typeof backend.CoreTicket]
		CoreId: [generatedBackend.CoreId, typeof backend.CoreId]
		Dialer: [generatedBackend.Dialer, typeof backend.Dialer]
		Listener: [generatedBackend.Listener, typeof backend.Listener]
		Introduction: [generatedBackend.Introduction, typeof backend.Introduction]
		Introduced: [generatedBackend.Introduced, typeof backend.Introduced]
		NewServerShare: [generatedBackend.NewServerShare, typeof backend.NewServerShare]
		SharedIconConfig: [generatedBackend.SharedIconConfig, typeof backend.SharedIconConfig]
		SharedIconBackground: [
			generatedBackend.SharedIconBackground,
			typeof backend.SharedIconBackground,
		]
		SharedInstanceId: [generatedBackend.SharedInstanceId, typeof backend.SharedInstanceId]
		InstanceInviteId: [generatedBackend.InstanceInviteId, typeof backend.InstanceInviteId]
		InstanceVersionId: [generatedBackend.InstanceVersionId, typeof backend.InstanceVersionId]
		InviteId: [generatedBackend.InviteId, typeof backend.InviteId]
		IconUpload: [generatedBackend.IconUpload, typeof backend.IconUpload]
		BlacklistedUser: [generatedBackend.BlacklistedUser, typeof backend.BlacklistedUser]
		ModeratedFile: [generatedBackend.ModeratedFile, typeof backend.ModeratedFile]
		CoreServerId: [generatedBackend.CoreServerId, typeof backend.CoreServerId]
		ServerInviteId: [generatedBackend.ServerInviteId, typeof backend.ServerInviteId]
		SharedInstanceFilter: [
			generatedBackend.SharedInstanceFilter,
			typeof backend.SharedInstanceFilter,
		]
		NewSharedInstance: [generatedBackend.NewSharedInstance, typeof backend.NewSharedInstance]
		CreatedId: [generatedBackend.CreatedId, typeof backend.CreatedId]
		SharedInstanceUpdate: [
			generatedBackend.SharedInstanceUpdate,
			typeof backend.SharedInstanceUpdate,
		]
		SharedInstance: [generatedBackend.SharedInstance, typeof backend.SharedInstance]
		LinkedServer: [generatedBackend.LinkedServer, typeof backend.LinkedServer]
		OnlineStatus: [generatedBackend.OnlineStatus, typeof backend.OnlineStatus]
		InstanceUsers: [generatedBackend.InstanceUsers, typeof backend.InstanceUsers]
		InstanceUser: [generatedBackend.InstanceUser, typeof backend.InstanceUser]
		JoinType: [generatedBackend.JoinType, typeof backend.JoinType]
		UserIds: [generatedBackend.UserIds, typeof backend.UserIds]
		FailedInvites: [generatedBackend.FailedInvites, typeof backend.FailedInvites]
		InviteLink: [generatedBackend.InviteLink, typeof backend.InviteLink]
		NewInviteLink: [generatedBackend.NewInviteLink, typeof backend.NewInviteLink]
		Invite: [generatedBackend.Invite, typeof backend.Invite]
		Inviter: [generatedBackend.Inviter, typeof backend.Inviter]
		InviteManager: [generatedBackend.InviteManager, typeof backend.InviteManager]
		InviteUser: [generatedBackend.InviteUser, typeof backend.InviteUser]
		InvitePreviewQuery: [generatedBackend.InvitePreviewQuery, typeof backend.InvitePreviewQuery]
		RemovedFile: [generatedBackend.RemovedFile, typeof backend.RemovedFile]
		VersionContent: [generatedBackend.VersionContent, typeof backend.VersionContent]
		VersionManifest: [generatedBackend.VersionManifest, typeof backend.VersionManifest]
		ExternalFile: [generatedBackend.ExternalFile, typeof backend.ExternalFile]
		InstanceVersion: [generatedBackend.InstanceVersion, typeof backend.InstanceVersion]
		VersionDownload: [generatedBackend.VersionDownload, typeof backend.VersionDownload]
		VersionUpload: [generatedBackend.VersionUpload, typeof backend.VersionUpload]
		VersionReports: [generatedBackend.VersionReports, typeof backend.VersionReports]
		NewInstanceVersion: [generatedBackend.NewInstanceVersion, typeof backend.NewInstanceVersion]
		VersionFault: [generatedBackend.VersionFault, typeof backend.VersionFault]
		FaultKind: [generatedBackend.FaultKind, typeof backend.FaultKind]
		ShareStorage: [generatedBackend.ShareStorage, typeof backend.ShareStorage]
		StoredShare: [generatedBackend.StoredShare, typeof backend.StoredShare]
		StoredVersion: [generatedBackend.StoredVersion, typeof backend.StoredVersion]
		BlacklistStatus: [generatedBackend.BlacklistStatus, typeof backend.BlacklistStatus]
		FollowedShare: [generatedBackend.FollowedShare, typeof backend.FollowedShare]
		OutsideAddress: [generatedBackend.OutsideAddress, typeof backend.OutsideAddress]
		NewPlayers: [generatedBackend.NewPlayers, typeof backend.NewPlayers]
		NewPlayerLink: [generatedBackend.NewPlayerLink, typeof backend.NewPlayerLink]
		Never: [generatedBackend.Never, typeof backend.Never]
		Role: [generatedBackend.Role, typeof backend.Role]
		UserCampaigns: [generatedBackend.UserCampaigns, typeof backend.UserCampaigns]
		UserLock: [generatedBackend.UserLock, typeof backend.UserLock]
		User: [generatedBackend.User, typeof backend.User]
		SearchUser: [generatedBackend.SearchUser, typeof backend.SearchUser]
		UserFriend: [generatedBackend.UserFriend, typeof backend.UserFriend]
		UserUpdate: [generatedBackend.UserUpdate, typeof backend.UserUpdate]
		AllProjects: [generatedBackend.AllProjects, typeof backend.AllProjects]
		Theme: [generatedBackend.Theme, typeof backend.Theme]
		LayoutOption: [generatedBackend.LayoutOption, typeof backend.LayoutOption]
		FriendPrivacy: [generatedBackend.FriendPrivacy, typeof backend.FriendPrivacy]
		InvitePrivacy: [generatedBackend.InvitePrivacy, typeof backend.InvitePrivacy]
		AppearancePreferences: [
			generatedBackend.AppearancePreferences,
			typeof backend.AppearancePreferences,
		]
		BehaviorPreferences: [generatedBackend.BehaviorPreferences, typeof backend.BehaviorPreferences]
		LocalizationPreferences: [
			generatedBackend.LocalizationPreferences,
			typeof backend.LocalizationPreferences,
		]
		LayoutPreferences: [generatedBackend.LayoutPreferences, typeof backend.LayoutPreferences]
		SidebarPreferences: [generatedBackend.SidebarPreferences, typeof backend.SidebarPreferences]
		SocialPreferences: [generatedBackend.SocialPreferences, typeof backend.SocialPreferences]
		UserPreferences: [generatedBackend.UserPreferences, typeof backend.UserPreferences]
		PreferencesUpdate: [generatedBackend.PreferencesUpdate, typeof backend.PreferencesUpdate]
		NotificationAction: [generatedBackend.NotificationAction, typeof backend.NotificationAction]
		Notification: [generatedBackend.Notification, typeof backend.Notification]
		SharedInstanceList: [generatedBackend.SharedInstanceList, typeof backend.SharedInstanceList]
		SharedInstanceChangeBody: [
			generatedBackend.SharedInstanceChangeBody,
			typeof backend.SharedInstanceChangeBody,
		]
		SharedInstanceChange: [
			generatedBackend.SharedInstanceChange,
			typeof backend.SharedInstanceChange,
		]
		UserStatus: [generatedBackend.UserStatus, typeof backend.UserStatus]
		ServerToClientMessage: [
			generatedBackend.ServerToClientMessage,
			typeof backend.ServerToClientMessage,
		]
		ClientToServerMessage: [
			generatedBackend.ClientToServerMessage,
			typeof backend.ClientToServerMessage,
		]
		FriendsSocketMessage: [
			generatedBackend.FriendsSocketMessage,
			typeof backend.FriendsSocketMessage,
		]
		UserRef: [generatedBackend.UserRef, typeof backend.UserRef]
		NotificationRef: [generatedBackend.NotificationRef, typeof backend.NotificationRef]
		AvatarRevision: [generatedBackend.AvatarRevision, typeof backend.AvatarRevision]
		IdList: [generatedBackend.IdList, typeof backend.IdList]
		UserSearch: [generatedBackend.UserSearch, typeof backend.UserSearch]
		IconFormat: [generatedBackend.IconFormat, typeof backend.IconFormat]
		SocketCode: [generatedBackend.SocketCode, typeof backend.SocketCode]
		Globals: [generatedBackend.Globals, typeof backend.Globals]
		NewAccount: [generatedBackend.NewAccount, typeof backend.NewAccount]
		LoginCredentials: [generatedBackend.LoginCredentials, typeof backend.LoginCredentials]
		TwoFactorLogin: [generatedBackend.TwoFactorLogin, typeof backend.TwoFactorLogin]
		TwoFactorRequired: [generatedBackend.TwoFactorRequired, typeof backend.TwoFactorRequired]
		TwoFactorChallenge: [generatedBackend.TwoFactorChallenge, typeof backend.TwoFactorChallenge]
		LoginAnswer: [generatedBackend.LoginAnswer, typeof backend.LoginAnswer]
		UserSession: [generatedBackend.UserSession, typeof backend.UserSession]
		AuthSession: [generatedBackend.AuthSession, typeof backend.AuthSession]
		SessionRef: [generatedBackend.SessionRef, typeof backend.SessionRef]
		PasswordReset: [generatedBackend.PasswordReset, typeof backend.PasswordReset]
		PasswordUpdate: [generatedBackend.PasswordUpdate, typeof backend.PasswordUpdate]
		TwoFactorSecret: [generatedBackend.TwoFactorSecret, typeof backend.TwoFactorSecret]
		TwoFactorSetup: [generatedBackend.TwoFactorSetup, typeof backend.TwoFactorSetup]
		BackupCodes: [generatedBackend.BackupCodes, typeof backend.BackupCodes]
		TwoFactorCode: [generatedBackend.TwoFactorCode, typeof backend.TwoFactorCode]
		EmailVerification: [generatedBackend.EmailVerification, typeof backend.EmailVerification]
		EmailUpdate: [generatedBackend.EmailUpdate, typeof backend.EmailUpdate]
		LockReason: [generatedBackend.LockReason, typeof backend.LockReason]
		ForcedPasswordReset: [generatedBackend.ForcedPasswordReset, typeof backend.ForcedPasswordReset]
		ScenarioLogin: [generatedBackend.ScenarioLogin, typeof backend.ScenarioLogin]
		EmailKind: [generatedBackend.EmailKind, typeof backend.EmailKind]
		OutboxEmail: [generatedBackend.OutboxEmail, typeof backend.OutboxEmail]
		SqlStatement: [generatedBackend.SqlStatement, typeof backend.SqlStatement]
		SqlAnswer: [generatedBackend.SqlAnswer, typeof backend.SqlAnswer]
	}>
>
/**
 * The backend's calls are Rpcs. Each takes the REST route's params, query and body fields as one
 * payload (raw bytes as `image`, a body that is not an object as `body`) and answers its response.
 */
type BackendRpc = RpcGroup.Rpcs<
	| typeof backend.PublicRpcs
	| typeof backend.AccountRpcs
	| typeof backend.CoreRpcs
	| typeof backend.DevRpcs
>
type PlainRoutes = typeof backend.http & typeof backend.labrinth

type Part<T> = [T] extends [null] ? {} : T
/** A body's fields join the payload, unless it is no object or a field's name is taken. */
type BodyPart<B, Taken> = [B] extends [void]
	? {}
	: [B] extends [Blob]
		? { image: Uint8Array }
		: [B] extends [readonly unknown[]]
			? { body: B }
			: [B] extends [object]
				? [keyof B & Taken] extends [never]
					? B
					: { body: B }
				: { body: B }
type Merged<T> = T extends { params: infer P; query: infer Q; body: infer B }
	? Part<P> & Part<Q> & BodyPart<B, keyof Part<P> | keyof Part<Q>>
	: never
type RestPayload<T> = [keyof Merged<T>] extends [never] ? void : Merged<T>

type RpcFits<T, R> = T extends { response: infer Response }
	? [Same<RestPayload<T>, Rpc.Payload<R>>, Same<Response, Rpc.Success<R>>] extends [true, true]
		? true
		: false
	: false

/** Each route of `Group` whose Rpc, or plain route, differs from it. */
type WrongBackendRoutes<Group> = {
	[K in keyof Group]: K extends BackendRpc['_tag']
		? RpcFits<RouteTypes<Group[K]>, Extract<BackendRpc, { readonly _tag: K }>> extends true
			? never
			: K
		: K extends keyof PlainRoutes
			? Same<RouteTypes<Group[K]>, RouteTypes<PlainRoutes[K]>> extends true
				? never
				: K
			: K
}[keyof Group]

export type BackendRoutes = None<
	| WrongBackendRoutes<typeof generatedBackend.cores>
	| WrongBackendRoutes<typeof generatedBackend.sharing>
	| WrongBackendRoutes<typeof generatedBackend.social>
	| WrongBackendRoutes<typeof generatedBackend.accounts>
	| WrongBackendRoutes<typeof generatedBackend.dev>
	| WrongBackendRoutes<typeof generatedBackend.backend>
>

export type CoreTypes = None<
	WrongTypes<{
		Health: [generatedCore.Health, typeof core.Health]
		ServerId: [generatedCore.ServerId, typeof core.ServerId]
		SessionId: [generatedCore.SessionId, typeof core.SessionId]
		OpStart: [generatedCore.OpStart, typeof core.OpStart]
		CoreUser: [generatedCore.CoreUser, typeof core.CoreUser]
		NewSession: [generatedCore.NewSession, typeof core.NewSession]
		SignedIn: [generatedCore.SignedIn, typeof core.SignedIn]
		CoreSession: [generatedCore.CoreSession, typeof core.CoreSession]
		ActivityQuery: [generatedCore.ActivityQuery, typeof core.ActivityQuery]
		ActionLogFilter: [generatedCore.ActionLogFilter, typeof core.ActionLogFilter]
		SortOrder: [generatedCore.SortOrder, typeof core.SortOrder]
		ActionLogResponse: [generatedCore.ActionLogResponse, typeof core.ActionLogResponse]
		UserResp: [generatedCore.UserResp, typeof core.UserResp]
		ActionEntry: [generatedCore.ActionEntry, typeof core.ActionEntry]
		ActionUser: [generatedCore.ActionUser, typeof core.ActionUser]
		EventLevel: [generatedCore.EventLevel, typeof core.EventLevel]
		EventLogQuery: [generatedCore.EventLogQuery, typeof core.EventLogQuery]
		EventLogPage: [generatedCore.EventLogPage, typeof core.EventLogPage]
		Action: [generatedCore.Action, typeof core.Action]
		CrashCause: [generatedCore.CrashCause, typeof core.CrashCause]
		PairingStatus: [generatedCore.PairingStatus, typeof core.PairingStatus]
		Topic: [generatedCore.Topic, typeof core.Topic]
		ClientMessage: [generatedCore.ClientMessage, typeof core.ClientMessage]
		CoreEvent: [generatedCore.CoreEvent, typeof core.CoreEvent]
		PowerState: [generatedCore.PowerState, typeof core.PowerState]
		BackupTask: [generatedCore.BackupTask, typeof core.BackupTask]
		BackupTaskState: [generatedCore.BackupTaskState, typeof core.BackupTaskState]
		Server: [generatedCore.Server, typeof core.Server]
		Net: [generatedCore.Net, typeof core.Net]
		JoinAddress: [generatedCore.JoinAddress, typeof core.JoinAddress]
		Status: [generatedCore.Status, typeof core.Status]
		Loader: [generatedCore.Loader, typeof core.Loader]
		Upstream: [generatedCore.Upstream, typeof core.Upstream]
		UpstreamKind: [generatedCore.UpstreamKind, typeof core.UpstreamKind]
		Flows: [generatedCore.Flows, typeof core.Flows]
		ServerIcon: [generatedCore.ServerIcon, typeof core.ServerIcon]
		ServerPower: [generatedCore.ServerPower, typeof core.ServerPower]
		UploadedModpack: [generatedCore.UploadedModpack, typeof core.UploadedModpack]
		LinkedInstance: [generatedCore.LinkedInstance, typeof core.LinkedInstance]
		LinkedPackState: [generatedCore.LinkedPackState, typeof core.LinkedPackState]
		NewServer: [generatedCore.NewServer, typeof core.NewServer]
		ServerUpdate: [generatedCore.ServerUpdate, typeof core.ServerUpdate]
		PowerAction: [generatedCore.PowerAction, typeof core.PowerAction]
		PowerChange: [generatedCore.PowerChange, typeof core.PowerChange]
		LoaderInstall: [generatedCore.LoaderInstall, typeof core.LoaderInstall]
		SharePush: [generatedCore.SharePush, typeof core.SharePush]
		SharedServer: [generatedCore.SharedServer, typeof core.SharedServer]
		InstanceFollow: [generatedCore.InstanceFollow, typeof core.InstanceFollow]
		FollowedInstance: [generatedCore.FollowedInstance, typeof core.FollowedInstance]
		RuntimeOptions: [generatedCore.RuntimeOptions, typeof core.RuntimeOptions]
		PatchRuntimeOptions: [generatedCore.PatchRuntimeOptions, typeof core.PatchRuntimeOptions]
		PropertiesFields: [generatedCore.PropertiesFields, typeof core.PropertiesFields]
		PatchPropertiesFields: [generatedCore.PatchPropertiesFields, typeof core.PatchPropertiesFields]
		KnownPropertiesFields: [generatedCore.KnownPropertiesFields, typeof core.KnownPropertiesFields]
		BackupRef: [generatedCore.BackupRef, typeof core.BackupRef]
		OperationRef: [generatedCore.OperationRef, typeof core.OperationRef]
		BackupsQueue: [generatedCore.BackupsQueue, typeof core.BackupsQueue]
		ActiveOperation: [generatedCore.ActiveOperation, typeof core.ActiveOperation]
		Backup: [generatedCore.Backup, typeof core.Backup]
		BackupStatus: [generatedCore.BackupStatus, typeof core.BackupStatus]
		BackupOperation: [generatedCore.BackupOperation, typeof core.BackupOperation]
		OperationType: [generatedCore.OperationType, typeof core.OperationType]
		OperationState: [generatedCore.OperationState, typeof core.OperationState]
		UserInfo: [generatedCore.UserInfo, typeof core.UserInfo]
		BackupOptions: [generatedCore.BackupOptions, typeof core.BackupOptions]
		PatchBackupOptions: [generatedCore.PatchBackupOptions, typeof core.PatchBackupOptions]
		RotationAck: [generatedCore.RotationAck, typeof core.RotationAck]
		PatchBackupOptionsResponse: [
			generatedCore.PatchBackupOptionsResponse,
			typeof core.PatchBackupOptionsResponse,
		]
		BackupRequest: [generatedCore.BackupRequest, typeof core.BackupRequest]
		PostBackupResponse: [generatedCore.PostBackupResponse, typeof core.PostBackupResponse]
		PatchBackup: [generatedCore.PatchBackup, typeof core.PatchBackup]
		DeleteManyBackupRequest: [
			generatedCore.DeleteManyBackupRequest,
			typeof core.DeleteManyBackupRequest,
		]
		UpdateStatus: [generatedCore.UpdateStatus, typeof core.UpdateStatus]
		Channel: [generatedCore.Channel, typeof core.Channel]
		FailedTrial: [generatedCore.FailedTrial, typeof core.FailedTrial]
		UpdateSettings: [generatedCore.UpdateSettings, typeof core.UpdateSettings]
		ApplyUpdate: [generatedCore.ApplyUpdate, typeof core.ApplyUpdate]
		Restarting: [generatedCore.Restarting, typeof core.Restarting]
		StorageSettings: [generatedCore.StorageSettings, typeof core.StorageSettings]
		StorageStatus: [generatedCore.StorageStatus, typeof core.StorageStatus]
		Eula: [generatedCore.Eula, typeof core.Eula]
		LogsQuery: [generatedCore.LogsQuery, typeof core.LogsQuery]
		CoreLogs: [generatedCore.CoreLogs, typeof core.CoreLogs]
		Machine: [generatedCore.Machine, typeof core.Machine]
		ReachabilityReport: [generatedCore.ReachabilityReport, typeof core.ReachabilityReport]
		Reach: [generatedCore.Reach, typeof core.Reach]
		ReachabilityCheck: [generatedCore.ReachabilityCheck, typeof core.ReachabilityCheck]
		Doctor: [generatedCore.Doctor, typeof core.Doctor]
		DoctorCheck: [generatedCore.DoctorCheck, typeof core.DoctorCheck]
		CheckState: [generatedCore.CheckState, typeof core.CheckState]
		CheckDetail: [generatedCore.CheckDetail, typeof core.CheckDetail]
		DiskUsage: [generatedCore.DiskUsage, typeof core.DiskUsage]
		ServerUsage: [generatedCore.ServerUsage, typeof core.ServerUsage]
		Performance: [generatedCore.Performance, typeof core.Performance]
		Memory: [generatedCore.Memory, typeof core.Memory]
		JvmFlags: [generatedCore.JvmFlags, typeof core.JvmFlags]
		Restarts: [generatedCore.Restarts, typeof core.Restarts]
		Schedule: [generatedCore.Schedule, typeof core.Schedule]
		Weekday: [generatedCore.Weekday, typeof core.Weekday]
		ConsoleCommand: [generatedCore.ConsoleCommand, typeof core.ConsoleCommand]
		JavaPath: [generatedCore.JavaPath, typeof core.JavaPath]
		ServerInsight: [generatedCore.ServerInsight, typeof core.ServerInsight]
		Crash: [generatedCore.Crash, typeof core.Crash]
	}>
>
export type CoreValues = None<WrongValues<typeof generatedCore, typeof core>>

export type EngineTypes = None<
	WrongTypes<{
		EngineEvent: [generatedEngine.EngineEvent, typeof engine.EngineEvent]
		LoadingPayload: [generatedEngine.LoadingPayload, typeof engine.LoadingPayload]
		LoadingBarType: [generatedEngine.LoadingBarType, typeof engine.LoadingBarType]
		ProcessPayload: [generatedEngine.ProcessPayload, typeof engine.ProcessPayload]
		ProcessPayloadType: [generatedEngine.ProcessPayloadType, typeof engine.ProcessPayloadType]
		InstancePayload: [generatedEngine.InstancePayload, typeof engine.InstancePayload]
		InstancePayloadType: [generatedEngine.InstancePayloadType, typeof engine.InstancePayloadType]
		InstallJobSnapshot: [generatedEngine.InstallJobSnapshot, typeof engine.InstallJobSnapshot]
		InstallJobKind: [generatedEngine.InstallJobKind, typeof engine.InstallJobKind]
		InstallJobStatus: [generatedEngine.InstallJobStatus, typeof engine.InstallJobStatus]
		InstallTarget: [generatedEngine.InstallTarget, typeof engine.InstallTarget]
		InstallPhaseId: [generatedEngine.InstallPhaseId, typeof engine.InstallPhaseId]
		InstallProgress: [generatedEngine.InstallProgress, typeof engine.InstallProgress]
		InstallProgressSecondary: [
			generatedEngine.InstallProgressSecondary,
			typeof engine.InstallProgressSecondary,
		]
		InstallPhaseDetails: [generatedEngine.InstallPhaseDetails, typeof engine.InstallPhaseDetails]
		InstallJavaStep: [generatedEngine.InstallJavaStep, typeof engine.InstallJavaStep]
		InstallJobDisplay: [generatedEngine.InstallJobDisplay, typeof engine.InstallJobDisplay]
		InstallErrorView: [generatedEngine.InstallErrorView, typeof engine.InstallErrorView]
		InstallApiErrorDetails: [
			generatedEngine.InstallApiErrorDetails,
			typeof engine.InstallApiErrorDetails,
		]
		InstallErrorContext: [generatedEngine.InstallErrorContext, typeof engine.InstallErrorContext]
		ImportLauncherType: [generatedEngine.ImportLauncherType, typeof engine.ImportLauncherType]
		WarningPayload: [generatedEngine.WarningPayload, typeof engine.WarningPayload]
		LogPayload: [generatedEngine.LogPayload, typeof engine.LogPayload]
		LogEvent: [generatedEngine.LogEvent, typeof engine.LogEvent]
		Log4jEvent: [generatedEngine.Log4jEvent, typeof engine.Log4jEvent]
		LoadingBar: [generatedEngine.LoadingBar, typeof engine.LoadingBar]
		GameInstance: [generatedEngine.GameInstance, typeof engine.GameInstance]
		InstanceLink: [generatedEngine.InstanceLink, typeof engine.InstanceLink]
		InstanceInstallStage: [generatedEngine.InstanceInstallStage, typeof engine.InstanceInstallStage]
		SharedInstanceAttachment: [
			generatedEngine.SharedInstanceAttachment,
			typeof engine.SharedInstanceAttachment,
		]
		SharedInstanceRole: [generatedEngine.SharedInstanceRole, typeof engine.SharedInstanceRole]
		ContentSetSyncStatus: [generatedEngine.ContentSetSyncStatus, typeof engine.ContentSetSyncStatus]
		InstanceSyncedOptions: [
			generatedEngine.InstanceSyncedOptions,
			typeof engine.InstanceSyncedOptions,
		]
		InstanceTabVisibility: [
			generatedEngine.InstanceTabVisibility,
			typeof engine.InstanceTabVisibility,
		]
		MemorySettings: [generatedEngine.MemorySettings, typeof engine.MemorySettings]
		WindowSize: [generatedEngine.WindowSize, typeof engine.WindowSize]
		Hooks: [generatedEngine.Hooks, typeof engine.Hooks]
		SandboxMode: [generatedEngine.SandboxMode, typeof engine.SandboxMode]
		SandboxSettings: [generatedEngine.SandboxSettings, typeof engine.SandboxSettings]
		SandboxOverrides: [generatedEngine.SandboxOverrides, typeof engine.SandboxOverrides]
		InstanceRef: [generatedEngine.InstanceRef, typeof engine.InstanceRef]
		InstanceIds: [generatedEngine.InstanceIds, typeof engine.InstanceIds]
		World: [generatedEngine.World, typeof engine.World]
		WorldWithInstance: [generatedEngine.WorldWithInstance, typeof engine.WorldWithInstance]
		WorldDetails: [generatedEngine.WorldDetails, typeof engine.WorldDetails]
		WorldType: [generatedEngine.WorldType, typeof engine.WorldType]
		DisplayStatus: [generatedEngine.DisplayStatus, typeof engine.DisplayStatus]
		SingleplayerGameMode: [generatedEngine.SingleplayerGameMode, typeof engine.SingleplayerGameMode]
		ServerPackStatus: [generatedEngine.ServerPackStatus, typeof engine.ServerPackStatus]
		ServerSource: [generatedEngine.ServerSource, typeof engine.ServerSource]
		DesyncServerMode: [generatedEngine.DesyncServerMode, typeof engine.DesyncServerMode]
		ProtocolVersion: [generatedEngine.ProtocolVersion, typeof engine.ProtocolVersion]
		ServerStatus: [generatedEngine.ServerStatus, typeof engine.ServerStatus]
		ServerPlayers: [generatedEngine.ServerPlayers, typeof engine.ServerPlayers]
		ServerGameProfile: [generatedEngine.ServerGameProfile, typeof engine.ServerGameProfile]
		ServerVersion: [generatedEngine.ServerVersion, typeof engine.ServerVersion]
		ServerStatusQuery: [generatedEngine.ServerStatusQuery, typeof engine.ServerStatusQuery]
		WorldSaveRef: [generatedEngine.WorldSaveRef, typeof engine.WorldSaveRef]
		InstanceServerRef: [generatedEngine.InstanceServerRef, typeof engine.InstanceServerRef]
		WorldDisplayStatusUpdate: [
			generatedEngine.WorldDisplayStatusUpdate,
			typeof engine.WorldDisplayStatusUpdate,
		]
		WorldRename: [generatedEngine.WorldRename, typeof engine.WorldRename]
		NewInstanceServer: [generatedEngine.NewInstanceServer, typeof engine.NewInstanceServer]
		ManagedInstanceServer: [
			generatedEngine.ManagedInstanceServer,
			typeof engine.ManagedInstanceServer,
		]
		InstanceServerUpdate: [generatedEngine.InstanceServerUpdate, typeof engine.InstanceServerUpdate]
		InstanceServerDesync: [generatedEngine.InstanceServerDesync, typeof engine.InstanceServerDesync]
		CategoryTag: [generatedEngine.CategoryTag, typeof engine.CategoryTag]
		LoaderTag: [generatedEngine.LoaderTag, typeof engine.LoaderTag]
		GameVersionTag: [generatedEngine.GameVersionTag, typeof engine.GameVersionTag]
		LoaderRef: [generatedEngine.LoaderRef, typeof engine.LoaderRef]
		LoaderManifest: [generatedEngine.LoaderManifest, typeof engine.LoaderManifest]
		LoaderGameVersion: [generatedEngine.LoaderGameVersion, typeof engine.LoaderGameVersion]
		LoaderVersion: [generatedEngine.LoaderVersion, typeof engine.LoaderVersion]
		LoaderVersionGroup: [generatedEngine.LoaderVersionGroup, typeof engine.LoaderVersionGroup]
		CacheKey: [generatedEngine.CacheKey, typeof engine.CacheKey]
		CacheKeys: [generatedEngine.CacheKeys, typeof engine.CacheKeys]
		CacheRead: [generatedEngine.CacheRead, typeof engine.CacheRead]
		CacheSearch: [generatedEngine.CacheSearch, typeof engine.CacheSearch]
		CacheBehaviour: [generatedEngine.CacheBehaviour, typeof engine.CacheBehaviour]
		CacheValueType: [generatedEngine.CacheValueType, typeof engine.CacheValueType]
		ModrinthProject: [generatedEngine.ModrinthProject, typeof engine.ModrinthProject]
		ModrinthProjectV3: [generatedEngine.ModrinthProjectV3, typeof engine.ModrinthProjectV3]
		ModrinthLicense: [generatedEngine.ModrinthLicense, typeof engine.ModrinthLicense]
		ModrinthGalleryItem: [generatedEngine.ModrinthGalleryItem, typeof engine.ModrinthGalleryItem]
		ModrinthDonationLink: [generatedEngine.ModrinthDonationLink, typeof engine.ModrinthDonationLink]
		ModrinthSideType: [generatedEngine.ModrinthSideType, typeof engine.ModrinthSideType]
		ModrinthVersion: [generatedEngine.ModrinthVersion, typeof engine.ModrinthVersion]
		ModrinthVersionFile: [generatedEngine.ModrinthVersionFile, typeof engine.ModrinthVersionFile]
		ModrinthFileType: [generatedEngine.ModrinthFileType, typeof engine.ModrinthFileType]
		ModrinthDependency: [generatedEngine.ModrinthDependency, typeof engine.ModrinthDependency]
		ModrinthDependencyType: [
			generatedEngine.ModrinthDependencyType,
			typeof engine.ModrinthDependencyType,
		]
		ModrinthUser: [generatedEngine.ModrinthUser, typeof engine.ModrinthUser]
		ModrinthTeamMember: [generatedEngine.ModrinthTeamMember, typeof engine.ModrinthTeamMember]
		ModrinthOrganization: [generatedEngine.ModrinthOrganization, typeof engine.ModrinthOrganization]
		ModrinthSearchResults: [
			generatedEngine.ModrinthSearchResults,
			typeof engine.ModrinthSearchResults,
		]
		ModrinthSearchResult: [generatedEngine.ModrinthSearchResult, typeof engine.ModrinthSearchResult]
		ModrinthSearchEntry: [generatedEngine.ModrinthSearchEntry, typeof engine.ModrinthSearchEntry]
		ModrinthSearchResultsV3: [
			generatedEngine.ModrinthSearchResultsV3,
			typeof engine.ModrinthSearchResultsV3,
		]
		ModrinthSearchResultV3: [
			generatedEngine.ModrinthSearchResultV3,
			typeof engine.ModrinthSearchResultV3,
		]
		JsonValue: [generatedEngine.JsonValue, typeof engine.JsonValue]
		Logs: [generatedEngine.Logs, typeof engine.Logs]
		LogType: [generatedEngine.LogType, typeof engine.LogType]
		CensoredString: [generatedEngine.CensoredString, typeof engine.CensoredString]
		LogListing: [generatedEngine.LogListing, typeof engine.LogListing]
		LogFileRef: [generatedEngine.LogFileRef, typeof engine.LogFileRef]
		ProcessMetadata: [generatedEngine.ProcessMetadata, typeof engine.ProcessMetadata]
		ProcessRef: [generatedEngine.ProcessRef, typeof engine.ProcessRef]
		JavaVersion: [generatedEngine.JavaVersion, typeof engine.JavaVersion]
		JavaInstallsQuery: [generatedEngine.JavaInstallsQuery, typeof engine.JavaInstallsQuery]
		InstanceFileItem: [generatedEngine.InstanceFileItem, typeof engine.InstanceFileItem]
		InstanceFilePath: [generatedEngine.InstanceFilePath, typeof engine.InstanceFilePath]
		InstanceFileWrite: [generatedEngine.InstanceFileWrite, typeof engine.InstanceFileWrite]
		InstanceFileMove: [generatedEngine.InstanceFileMove, typeof engine.InstanceFileMove]
		InstanceFileDelete: [generatedEngine.InstanceFileDelete, typeof engine.InstanceFileDelete]
		InstanceZipExtract: [generatedEngine.InstanceZipExtract, typeof engine.InstanceZipExtract]
		ExtractDryRunResult: [generatedEngine.ExtractDryRunResult, typeof engine.ExtractDryRunResult]
		InstanceFileStat: [generatedEngine.InstanceFileStat, typeof engine.InstanceFileStat]
		InstanceFileKind: [generatedEngine.InstanceFileKind, typeof engine.InstanceFileKind]
		InstanceZipRequest: [generatedEngine.InstanceZipRequest, typeof engine.InstanceZipRequest]
		InstanceUploadRef: [generatedEngine.InstanceUploadRef, typeof engine.InstanceUploadRef]
		InstanceUploadScope: [generatedEngine.InstanceUploadScope, typeof engine.InstanceUploadScope]
		UploadScope: [generatedEngine.UploadScope, typeof engine.UploadScope]
		InstanceUploadStatus: [generatedEngine.InstanceUploadStatus, typeof engine.InstanceUploadStatus]
		InstanceUpload: [generatedEngine.InstanceUpload, typeof engine.InstanceUpload]
		EditedInstanceIcon: [generatedEngine.EditedInstanceIcon, typeof engine.EditedInstanceIcon]
		InstanceInstall: [generatedEngine.InstanceInstall, typeof engine.InstanceInstall]
		ContentUpdateSelection: [
			generatedEngine.ContentUpdateSelection,
			typeof engine.ContentUpdateSelection,
		]
		SharedVersionRef: [generatedEngine.SharedVersionRef, typeof engine.SharedVersionRef]
		SharedInstanceRef: [generatedEngine.SharedInstanceRef, typeof engine.SharedInstanceRef]
		SharedInstanceInviteRef: [
			generatedEngine.SharedInstanceInviteRef,
			typeof engine.SharedInstanceInviteRef,
		]
		SharedInstanceName: [generatedEngine.SharedInstanceName, typeof engine.SharedInstanceName]
		SharedInstanceInstall: [
			generatedEngine.SharedInstanceInstall,
			typeof engine.SharedInstanceInstall,
		]
		SharedHistoryKept: [generatedEngine.SharedHistoryKept, typeof engine.SharedHistoryKept]
		InstallJobQuery: [generatedEngine.InstallJobQuery, typeof engine.InstallJobQuery]
		InstallJobRef: [generatedEngine.InstallJobRef, typeof engine.InstallJobRef]
		InstallJobSupportDetails: [
			generatedEngine.InstallJobSupportDetails,
			typeof engine.InstallJobSupportDetails,
		]
		InstallJobSupportPaste: [
			generatedEngine.InstallJobSupportPaste,
			typeof engine.InstallJobSupportPaste,
		]
		SharedInstanceUpdatePreview: [
			generatedEngine.SharedInstanceUpdatePreview,
			typeof engine.SharedInstanceUpdatePreview,
		]
		SharedInstanceUpdateDiff: [
			generatedEngine.SharedInstanceUpdateDiff,
			typeof engine.SharedInstanceUpdateDiff,
		]
		SharedInstanceUpdateDiffType: [
			generatedEngine.SharedInstanceUpdateDiffType,
			typeof engine.SharedInstanceUpdateDiffType,
		]
		SharedInstanceHistoryEntry: [
			generatedEngine.SharedInstanceHistoryEntry,
			typeof engine.SharedInstanceHistoryEntry,
		]
		SharedInstanceInstallPreview: [
			generatedEngine.SharedInstanceInstallPreview,
			typeof engine.SharedInstanceInstallPreview,
		]
		SharedInstanceExternalFilePreview: [
			generatedEngine.SharedInstanceExternalFilePreview,
			typeof engine.SharedInstanceExternalFilePreview,
		]
		SharedInstanceInviteInstallPreview: [
			generatedEngine.SharedInstanceInviteInstallPreview,
			typeof engine.SharedInstanceInviteInstallPreview,
		]
		SharedInstanceInviteCreator: [
			generatedEngine.SharedInstanceInviteCreator,
			typeof engine.SharedInstanceInviteCreator,
		]
		SharedHistorySettings: [
			generatedEngine.SharedHistorySettings,
			typeof engine.SharedHistorySettings,
		]
		InstanceUpdate: [generatedEngine.InstanceUpdate, typeof engine.InstanceUpdate]
		ContentFile: [generatedEngine.ContentFile, typeof engine.ContentFile]
		FileMetadata: [generatedEngine.FileMetadata, typeof engine.FileMetadata]
		ProjectType: [generatedEngine.ProjectType, typeof engine.ProjectType]
		ContentSourceKind: [generatedEngine.ContentSourceKind, typeof engine.ContentSourceKind]
		ContentItem: [generatedEngine.ContentItem, typeof engine.ContentItem]
		ContentItemProject: [generatedEngine.ContentItemProject, typeof engine.ContentItemProject]
		ContentItemVersion: [generatedEngine.ContentItemVersion, typeof engine.ContentItemVersion]
		ContentItemOwner: [generatedEngine.ContentItemOwner, typeof engine.ContentItemOwner]
		OwnerType: [generatedEngine.OwnerType, typeof engine.OwnerType]
		VersionEnvironment: [generatedEngine.VersionEnvironment, typeof engine.VersionEnvironment]
		EmbeddedContentMetadata: [
			generatedEngine.EmbeddedContentMetadata,
			typeof engine.EmbeddedContentMetadata,
		]
		SyncedPackInfo: [generatedEngine.SyncedPackInfo, typeof engine.SyncedPackInfo]
		LinkedModpackInfo: [generatedEngine.LinkedModpackInfo, typeof engine.LinkedModpackInfo]
		InstanceInstallCandidate: [
			generatedEngine.InstanceInstallCandidate,
			typeof engine.InstanceInstallCandidate,
		]
		InstanceInstallTarget: [
			generatedEngine.InstanceInstallTarget,
			typeof engine.InstanceInstallTarget,
		]
		InstallCandidatesQuery: [
			generatedEngine.InstallCandidatesQuery,
			typeof engine.InstallCandidatesQuery,
		]
		DependencyContentQuery: [
			generatedEngine.DependencyContentQuery,
			typeof engine.DependencyContentQuery,
		]
		ProjectIdQuery: [generatedEngine.ProjectIdQuery, typeof engine.ProjectIdQuery]
		NewProject: [generatedEngine.NewProject, typeof engine.NewProject]
		DownloadReason: [generatedEngine.DownloadReason, typeof engine.DownloadReason]
		InstallProjectWithDependenciesRequest: [
			generatedEngine.InstallProjectWithDependenciesRequest,
			typeof engine.InstallProjectWithDependenciesRequest,
		]
		ContentType: [generatedEngine.ContentType, typeof engine.ContentType]
		ResolutionPreferences: [
			generatedEngine.ResolutionPreferences,
			typeof engine.ResolutionPreferences,
		]
		ResolveContentPlan: [generatedEngine.ResolveContentPlan, typeof engine.ResolveContentPlan]
		ResolvedContent: [generatedEngine.ResolvedContent, typeof engine.ResolvedContent]
		SkippedContent: [generatedEngine.SkippedContent, typeof engine.SkippedContent]
		SkippedReason: [generatedEngine.SkippedReason, typeof engine.SkippedReason]
		ProjectPath: [generatedEngine.ProjectPath, typeof engine.ProjectPath]
		ProjectVersionSwitch: [generatedEngine.ProjectVersionSwitch, typeof engine.ProjectVersionSwitch]
		ProjectToggle: [generatedEngine.ProjectToggle, typeof engine.ProjectToggle]
		ProjectLock: [generatedEngine.ProjectLock, typeof engine.ProjectLock]
		ModpackProject: [generatedEngine.ModpackProject, typeof engine.ModpackProject]
		ModpackVersion: [generatedEngine.ModpackVersion, typeof engine.ModpackVersion]
		ExportCandidatesQuery: [
			generatedEngine.ExportCandidatesQuery,
			typeof engine.ExportCandidatesQuery,
		]
		PackExportCandidate: [generatedEngine.PackExportCandidate, typeof engine.PackExportCandidate]
		PackExportCandidateType: [
			generatedEngine.PackExportCandidateType,
			typeof engine.PackExportCandidateType,
		]
		ServerSides: [generatedEngine.ServerSides, typeof engine.ServerSides]
		ContentSide: [generatedEngine.ContentSide, typeof engine.ContentSide]
		SideChange: [generatedEngine.SideChange, typeof engine.SideChange]
		SidesUnlocked: [generatedEngine.SidesUnlocked, typeof engine.SidesUnlocked]
		SharedInstanceUsers: [generatedEngine.SharedInstanceUsers, typeof engine.SharedInstanceUsers]
		SharedInstanceUser: [generatedEngine.SharedInstanceUser, typeof engine.SharedInstanceUser]
		SharedInstanceJoinType: [
			generatedEngine.SharedInstanceJoinType,
			typeof engine.SharedInstanceJoinType,
		]
		SharedUsersRemoval: [generatedEngine.SharedUsersRemoval, typeof engine.SharedUsersRemoval]
		SharedInstanceInvite: [generatedEngine.SharedInstanceInvite, typeof engine.SharedInstanceInvite]
		SharedInstanceInviteLink: [
			generatedEngine.SharedInstanceInviteLink,
			typeof engine.SharedInstanceInviteLink,
		]
		NewSharedInviteLink: [generatedEngine.NewSharedInviteLink, typeof engine.NewSharedInviteLink]
		SharedInstancePublishPreview: [
			generatedEngine.SharedInstancePublishPreview,
			typeof engine.SharedInstancePublishPreview,
		]
		SharedInstancePublishFile: [
			generatedEngine.SharedInstancePublishFile,
			typeof engine.SharedInstancePublishFile,
		]
		SharedInstanceRelinkPreview: [
			generatedEngine.SharedInstanceRelinkPreview,
			typeof engine.SharedInstanceRelinkPreview,
		]
		SharedInstanceRelinkBlocker: [
			generatedEngine.SharedInstanceRelinkBlocker,
			typeof engine.SharedInstanceRelinkBlocker,
		]
		SharedInstanceRelinkQuery: [
			generatedEngine.SharedInstanceRelinkQuery,
			typeof engine.SharedInstanceRelinkQuery,
		]
		SharedInstanceRelink: [generatedEngine.SharedInstanceRelink, typeof engine.SharedInstanceRelink]
		CachedSharedInstanceSummary: [
			generatedEngine.CachedSharedInstanceSummary,
			typeof engine.CachedSharedInstanceSummary,
		]
	}>
>
export type EngineValues = None<WrongValues<typeof generatedEngine, typeof engine>>

export type AppTypes = None<
	WrongTypes<{
		Boot: [generatedApp.Boot, typeof app.Boot]
		Platform: [generatedApp.Platform, typeof app.Platform]
		CoreTarget: [generatedApp.CoreTarget, typeof app.CoreTarget]
		CoreRoute: [generatedApp.CoreRoute, typeof app.CoreRoute]
		Reached: [generatedApp.Reached, typeof app.Reached]
		NewCoreSession: [generatedApp.NewCoreSession, typeof app.NewCoreSession]
		CoreSessionKey: [generatedApp.CoreSessionKey, typeof app.CoreSessionKey]
		LocalFileQuery: [generatedApp.LocalFileQuery, typeof app.LocalFileQuery]
		ThumbnailQuery: [generatedApp.ThumbnailQuery, typeof app.ThumbnailQuery]
		RemoteIcon: [generatedApp.RemoteIcon, typeof app.RemoteIcon]
		FileStat: [generatedApp.FileStat, typeof app.FileStat]
		OpenDialog: [generatedApp.OpenDialog, typeof app.OpenDialog]
		SaveDialog: [generatedApp.SaveDialog, typeof app.SaveDialog]
		DialogFilter: [generatedApp.DialogFilter, typeof app.DialogFilter]
		ExternalLink: [generatedApp.ExternalLink, typeof app.ExternalLink]
		LocalPath: [generatedApp.LocalPath, typeof app.LocalPath]
		AppFolder: [generatedApp.AppFolder, typeof app.AppFolder]
		NewShortcut: [generatedApp.NewShortcut, typeof app.NewShortcut]
		WebviewLog: [generatedApp.WebviewLog, typeof app.WebviewLog]
		WebviewLogLevel: [generatedApp.WebviewLogLevel, typeof app.WebviewLogLevel]
		LocalEvent: [generatedApp.LocalEvent, typeof app.LocalEvent]
		AppEvent: [generatedApp.AppEvent, typeof app.AppEvent]
		Command: [generatedApp.Command, typeof app.Command]
		AmberiteCommand: [generatedApp.AmberiteCommand, typeof app.AmberiteCommand]
		RecentIconConfigs: [generatedApp.RecentIconConfigs, typeof app.RecentIconConfigs]
		IdParams: [generatedApp.IdParams, typeof app.IdParams]
		GameSettingsEditorState: [
			generatedApp.GameSettingsEditorState,
			typeof app.GameSettingsEditorState,
		]
		GameSettingCategory: [generatedApp.GameSettingCategory, typeof app.GameSettingCategory]
		EditableGameSetting: [generatedApp.EditableGameSetting, typeof app.EditableGameSetting]
		GameOptionKind: [generatedApp.GameOptionKind, typeof app.GameOptionKind]
		GameOptionCanonicalValue: [
			generatedApp.GameOptionCanonicalValue,
			typeof app.GameOptionCanonicalValue,
		]
		GameOptionValueState: [generatedApp.GameOptionValueState, typeof app.GameOptionValueState]
		GameOptionEditor: [generatedApp.GameOptionEditor, typeof app.GameOptionEditor]
		GameOptionEditorChoice: [generatedApp.GameOptionEditorChoice, typeof app.GameOptionEditorChoice]
		GameOptionCompatibilitySummary: [
			generatedApp.GameOptionCompatibilitySummary,
			typeof app.GameOptionCompatibilitySummary,
		]
		GameOptionCompatibilityBucket: [
			generatedApp.GameOptionCompatibilityBucket,
			typeof app.GameOptionCompatibilityBucket,
		]
		GameOptionCompatibilityStatus: [
			generatedApp.GameOptionCompatibilityStatus,
			typeof app.GameOptionCompatibilityStatus,
		]
		GameOptionMappingKind: [generatedApp.GameOptionMappingKind, typeof app.GameOptionMappingKind]
		GameOptionCompatibilityReason: [
			generatedApp.GameOptionCompatibilityReason,
			typeof app.GameOptionCompatibilityReason,
		]
		GameOptionValidationError: [
			generatedApp.GameOptionValidationError,
			typeof app.GameOptionValidationError,
		]
		UpdateGameSettingsRequest: [
			generatedApp.UpdateGameSettingsRequest,
			typeof app.UpdateGameSettingsRequest,
		]
		GameSettingChange: [generatedApp.GameSettingChange, typeof app.GameSettingChange]
		SaveGameSettingsResult: [generatedApp.SaveGameSettingsResult, typeof app.SaveGameSettingsResult]
		GameOptionsSourceCandidate: [
			generatedApp.GameOptionsSourceCandidate,
			typeof app.GameOptionsSourceCandidate,
		]
		GameOptionsSourceDisabledReason: [
			generatedApp.GameOptionsSourceDisabledReason,
			typeof app.GameOptionsSourceDisabledReason,
		]
		GameSettingLabelsRequest: [
			generatedApp.GameSettingLabelsRequest,
			typeof app.GameSettingLabelsRequest,
		]
		GameSettingLocaleLabels: [
			generatedApp.GameSettingLocaleLabels,
			typeof app.GameSettingLocaleLabels,
		]
		GameSettingLocaleLabel: [generatedApp.GameSettingLocaleLabel, typeof app.GameSettingLocaleLabel]
		GameSettingSource: [generatedApp.GameSettingSource, typeof app.GameSettingSource]
		GameSettingSourceProject: [
			generatedApp.GameSettingSourceProject,
			typeof app.GameSettingSourceProject,
		]
		SyncedOption: [generatedApp.SyncedOption, typeof app.SyncedOption]
		InstanceSyncedOptionUpdate: [
			generatedApp.InstanceSyncedOptionUpdate,
			typeof app.InstanceSyncedOptionUpdate,
		]
		SyncedOptionJoinResolution: [
			generatedApp.SyncedOptionJoinResolution,
			typeof app.SyncedOptionJoinResolution,
		]
		SyncedOptionQuery: [generatedApp.SyncedOptionQuery, typeof app.SyncedOptionQuery]
		SyncedOptionJoinPreview: [
			generatedApp.SyncedOptionJoinPreview,
			typeof app.SyncedOptionJoinPreview,
		]
		SyncedOptionJoinAction: [generatedApp.SyncedOptionJoinAction, typeof app.SyncedOptionJoinAction]
		SyncedOptionsOverview: [generatedApp.SyncedOptionsOverview, typeof app.SyncedOptionsOverview]
		SyncedOptionCapability: [generatedApp.SyncedOptionCapability, typeof app.SyncedOptionCapability]
		GlobalSyncedOptions: [generatedApp.GlobalSyncedOptions, typeof app.GlobalSyncedOptions]
		GlobalSyncedOptionUpdate: [
			generatedApp.GlobalSyncedOptionUpdate,
			typeof app.GlobalSyncedOptionUpdate,
		]
		SyncedOptionsRebuild: [generatedApp.SyncedOptionsRebuild, typeof app.SyncedOptionsRebuild]
		CommandHistory: [generatedApp.CommandHistory, typeof app.CommandHistory]
		SyncedServer: [generatedApp.SyncedServer, typeof app.SyncedServer]
		SyncedPackType: [generatedApp.SyncedPackType, typeof app.SyncedPackType]
		SyncedPackQuery: [generatedApp.SyncedPackQuery, typeof app.SyncedPackQuery]
		SyncedPacks: [generatedApp.SyncedPacks, typeof app.SyncedPacks]
		NewSyncedPack: [generatedApp.NewSyncedPack, typeof app.NewSyncedPack]
		SyncedPackUpdate: [generatedApp.SyncedPackUpdate, typeof app.SyncedPackUpdate]
		InstancePack: [generatedApp.InstancePack, typeof app.InstancePack]
		InstancePackParams: [generatedApp.InstancePackParams, typeof app.InstancePackParams]
		PackSyncPreview: [generatedApp.PackSyncPreview, typeof app.PackSyncPreview]
		PackSyncTarget: [generatedApp.PackSyncTarget, typeof app.PackSyncTarget]
		DesyncQuery: [generatedApp.DesyncQuery, typeof app.DesyncQuery]
		ScreenshotFile: [generatedApp.ScreenshotFile, typeof app.ScreenshotFile]
		ScreenshotKey: [generatedApp.ScreenshotKey, typeof app.ScreenshotKey]
		ScreenshotEdit: [generatedApp.ScreenshotEdit, typeof app.ScreenshotEdit]
		ScreenshotEditSaveMode: [generatedApp.ScreenshotEditSaveMode, typeof app.ScreenshotEditSaveMode]
		ScreenshotExport: [generatedApp.ScreenshotExport, typeof app.ScreenshotExport]
		ScreenshotMove: [generatedApp.ScreenshotMove, typeof app.ScreenshotMove]
		ScreenshotGroup: [generatedApp.ScreenshotGroup, typeof app.ScreenshotGroup]
		NewScreenshotGroup: [generatedApp.NewScreenshotGroup, typeof app.NewScreenshotGroup]
		ScreenshotGroupUpdate: [generatedApp.ScreenshotGroupUpdate, typeof app.ScreenshotGroupUpdate]
		ScreenshotGroupMembershipUpdate: [
			generatedApp.ScreenshotGroupMembershipUpdate,
			typeof app.ScreenshotGroupMembershipUpdate,
		]
		ScreenshotGroupImport: [generatedApp.ScreenshotGroupImport, typeof app.ScreenshotGroupImport]
		Cape: [generatedApp.Cape, typeof app.Cape]
		Skin: [generatedApp.Skin, typeof app.Skin]
		SkinModel: [generatedApp.SkinModel, typeof app.SkinModel]
		SkinSource: [generatedApp.SkinSource, typeof app.SkinSource]
		NewCustomSkin: [generatedApp.NewCustomSkin, typeof app.NewCustomSkin]
		CustomSkinSave: [generatedApp.CustomSkinSave, typeof app.CustomSkinSave]
		SkinFlushQuery: [generatedApp.SkinFlushQuery, typeof app.SkinFlushQuery]
		UrlOrBlob: [generatedApp.UrlOrBlob, typeof app.UrlOrBlob]
		SkinPreviewRender: [generatedApp.SkinPreviewRender, typeof app.SkinPreviewRender]
		SkinEarsQuery: [generatedApp.SkinEarsQuery, typeof app.SkinEarsQuery]
		SkinEars: [generatedApp.SkinEars, typeof app.SkinEars]
		SkinEarsTexturePair: [generatedApp.SkinEarsTexturePair, typeof app.SkinEarsTexturePair]
		SkinEarsTexture: [generatedApp.SkinEarsTexture, typeof app.SkinEarsTexture]
		DebugExport: [generatedApp.DebugExport, typeof app.DebugExport]
		ExternalSave: [generatedApp.ExternalSave, typeof app.ExternalSave]
		LocalUpload: [generatedApp.LocalUpload, typeof app.LocalUpload]
		InstanceFileSave: [generatedApp.InstanceFileSave, typeof app.InstanceFileSave]
		OpResponse: [generatedApp.OpResponse, typeof app.OpResponse]
		AvailableUpdate: [generatedApp.AvailableUpdate, typeof app.AvailableUpdate]
		UpdateDownload: [generatedApp.UpdateDownload, typeof app.UpdateDownload]
		RestartAfterUpdate: [generatedApp.RestartAfterUpdate, typeof app.RestartAfterUpdate]
		MinecraftAccountSummary: [
			generatedApp.MinecraftAccountSummary,
			typeof app.MinecraftAccountSummary,
		]
		MinecraftProfile: [generatedApp.MinecraftProfile, typeof app.MinecraftProfile]
		MinecraftSkin: [generatedApp.MinecraftSkin, typeof app.MinecraftSkin]
		MinecraftCape: [generatedApp.MinecraftCape, typeof app.MinecraftCape]
		MinecraftCharacterExpressionState: [
			generatedApp.MinecraftCharacterExpressionState,
			typeof app.MinecraftCharacterExpressionState,
		]
		MinecraftAccountParams: [generatedApp.MinecraftAccountParams, typeof app.MinecraftAccountParams]
		ModrinthCredentials: [generatedApp.ModrinthCredentials, typeof app.ModrinthCredentials]
		ModrinthSignIn: [generatedApp.ModrinthSignIn, typeof app.ModrinthSignIn]
		ModrinthAuthFlow: [generatedApp.ModrinthAuthFlow, typeof app.ModrinthAuthFlow]
		ServerJoin: [generatedApp.ServerJoin, typeof app.ServerJoin]
		SingleplayerJoin: [generatedApp.SingleplayerJoin, typeof app.SingleplayerJoin]
		InstanceVisibility: [generatedApp.InstanceVisibility, typeof app.InstanceVisibility]
		RecentWorldsQuery: [generatedApp.RecentWorldsQuery, typeof app.RecentWorldsQuery]
		InstanceGroupDefinition: [
			generatedApp.InstanceGroupDefinition,
			typeof app.InstanceGroupDefinition,
		]
		InstanceGroupMembershipUpdate: [
			generatedApp.InstanceGroupMembershipUpdate,
			typeof app.InstanceGroupMembershipUpdate,
		]
		InstanceGroupRef: [generatedApp.InstanceGroupRef, typeof app.InstanceGroupRef]
		NewInstanceGroup: [generatedApp.NewInstanceGroup, typeof app.NewInstanceGroup]
		InstanceGroupUpdate: [generatedApp.InstanceGroupUpdate, typeof app.InstanceGroupUpdate]
		InstanceGroupsChangedPayload: [
			generatedApp.InstanceGroupsChangedPayload,
			typeof app.InstanceGroupsChangedPayload,
		]
		OnboardingChecklist: [generatedApp.OnboardingChecklist, typeof app.OnboardingChecklist]
		FriendPayload: [generatedApp.FriendPayload, typeof app.FriendPayload]
		FriendStatusPayload: [generatedApp.FriendStatusPayload, typeof app.FriendStatusPayload]
		CommandPayload: [generatedApp.CommandPayload, typeof app.CommandPayload]
		Settings: [generatedApp.Settings, typeof app.Settings]
		AppTheme: [generatedApp.AppTheme, typeof app.AppTheme]
		DefaultPage: [generatedApp.DefaultPage, typeof app.DefaultPage]
		FeatureFlag: [generatedApp.FeatureFlag, typeof app.FeatureFlag]
		JavaTest: [generatedApp.JavaTest, typeof app.JavaTest]
		JavaAtPath: [generatedApp.JavaAtPath, typeof app.JavaAtPath]
		Launcher: [generatedApp.Launcher, typeof app.Launcher]
		LauncherFolder: [generatedApp.LauncherFolder, typeof app.LauncherFolder]
		ImportableInstance: [generatedApp.ImportableInstance, typeof app.ImportableInstance]
		InstanceToImport: [generatedApp.InstanceToImport, typeof app.InstanceToImport]
		ImportJob: [generatedApp.ImportJob, typeof app.ImportJob]
		CreatePackLocation: [generatedApp.CreatePackLocation, typeof app.CreatePackLocation]
		InstallModpackPreview: [generatedApp.InstallModpackPreview, typeof app.InstallModpackPreview]
		InstallCreateInstanceRequest: [
			generatedApp.InstallCreateInstanceRequest,
			typeof app.InstallCreateInstanceRequest,
		]
		PackInstall: [generatedApp.PackInstall, typeof app.PackInstall]
		InstallPostInstallEdit: [generatedApp.InstallPostInstallEdit, typeof app.InstallPostInstallEdit]
		InstancePlay: [generatedApp.InstancePlay, typeof app.InstancePlay]
		ContentPathQuery: [generatedApp.ContentPathQuery, typeof app.ContentPathQuery]
		LocalProject: [generatedApp.LocalProject, typeof app.LocalProject]
		LocalContentFile: [generatedApp.LocalContentFile, typeof app.LocalContentFile]
		MrpackExport: [generatedApp.MrpackExport, typeof app.MrpackExport]
		LocalIcon: [generatedApp.LocalIcon, typeof app.LocalIcon]
		GeneratedIcon: [generatedApp.GeneratedIcon, typeof app.GeneratedIcon]
		GeneratedInstanceIcon: [generatedApp.GeneratedInstanceIcon, typeof app.GeneratedInstanceIcon]
		SharePublish: [generatedApp.SharePublish, typeof app.SharePublish]
	}>
>
export type AppValues = None<WrongValues<typeof generatedApp, typeof app>>
