/**
 * The App as a whole, as only its desktop host knows it: what it runs on, its updates, the
 * first-run checklist, the links and files it is asked to open, its own folders and Java checks,
 * and long jobs that report how far they got.
 */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { JavaVersion } from './engine/java'
import { hostPath, Num } from './engine/shared'

export const Platform = Schema.Literals(['windows', 'macos', 'linux'])
export type Platform = typeof Platform.Type

/** What the App is and runs on, fixed while it runs. */
export const AppInfo = Schema.Struct({
	version: Schema.String,
	platform: Platform,
	osVersion: Schema.String,
	/** A debug build. */
	dev: Schema.Boolean,
	/** The build can update itself. */
	updatesEnabled: Schema.Boolean,
})
export type AppInfo = typeof AppInfo.Type

/** Where the App keeps its instances and data, and where a pending move takes them. */
export const AppDirectory = Schema.Struct({
	current: hostPath(),
	/** Where the data moves at the next start, or null when it stays. */
	movingTo: Schema.NullOr(hostPath()),
})
export type AppDirectory = typeof AppDirectory.Type

/** Where the App's update stands. Downloading reports how far it got, from 0 to 1. */
export const AppUpdate = Schema.TaggedUnion({
	/** No check found a newer release, or none ran yet. */
	UpToDate: {},
	Available: { version: Schema.String, size: Schema.NullOr(Num.u64) },
	Downloading: { version: Schema.String, progress: Schema.Number },
	/** Installs when the App exits, or now with `RestartApp`. */
	Downloaded: { version: Schema.String },
})
export type AppUpdate = typeof AppUpdate.Type

/** The build cannot update itself. */
export class UpdatesUnsupported extends Schema.TaggedError<UpdatesUnsupported>()(
	'UpdatesUnsupported',
	{},
) {}

/** The update server could not be reached, or refused. */
export class UpdateFailed extends Schema.TaggedError<UpdateFailed>()('UpdateFailed', {
	detail: Schema.String,
}) {}

/** What a new user has done yet, and whether the checklist still shows. */
export const Onboarding = Schema.Struct({
	createdInstance: Schema.Boolean,
	signedIntoMinecraft: Schema.Boolean,
	/** It hides for good once both are done. */
	showChecklist: Schema.Boolean,
})
export type Onboarding = typeof Onboarding.Type

/**
 * A link or file the App was asked to open. `amberite://` and `modrinth://` links, and `.mrpack`
 * files, each become one of these; the page acts on it.
 */
export const OpenRequest = Schema.TaggedUnion({
	/** `/mod/<id>`, `/modpack/<id>`: show the project and offer to install it. */
	InstallProject: { projectId: Schema.String },
	/** `/version/<id>`: install that version of its project. */
	InstallVersion: { versionId: Schema.String },
	/** `/server/<id>`: a server project, to show and play. */
	PlayServerProject: { projectId: Schema.String },
	/** `/launch/instance/<id>`, into a server or a singleplayer world when one is given. */
	LaunchInstance: {
		instanceId: Schema.String,
		server: Schema.NullOr(Schema.String),
		singleplayerWorld: Schema.NullOr(Schema.String),
	},
	/** `/share/<invite>`: an invite to a shared instance. */
	AcceptInvite: { inviteId: Schema.String },
	/** `/hosting/<server>/<world>`: play a world on a Core's server. */
	PlayHostingServer: { serverId: Schema.String, worldId: Schema.String },
	/** `amberite://approve/<code>`: pair the Core showing this code. */
	ApproveCore: { code: Schema.String },
	/** A modpack file to install as a new instance. */
	InstallModpackFile: { path: hostPath() },
})
export type OpenRequest = typeof OpenRequest.Type

/** A request waiting for a window to take it. */
export const PendingOpenRequest = Schema.Struct({ id: Num.u64, request: OpenRequest })
export type PendingOpenRequest = typeof PendingOpenRequest.Type

/** One of the App's own folders, opened in the file manager. */
export const AppFolder = Schema.Literals(['data', 'logs', 'databaseBackups', 'syncedOptions'])
export type AppFolder = typeof AppFolder.Type

/** How far a long job got: bytes done, of `total` when known. */
export const Progress = Schema.Struct({ done: Num.u64, total: Schema.NullOr(Num.u64) })
export type Progress = typeof Progress.Type

export const DebugExportStage = Schema.Literals(['preparing', 'exporting', 'finishing'])
export type DebugExportStage = typeof DebugExportStage.Type

/** Why the sandbox refused a program: the instance may not use the network, or nothing may reach it. */
export const BlockedReason = Schema.Literals(['networkOff', 'neverAllowed'])
export type BlockedReason = typeof BlockedReason.Type

/**
 * A program on this computer that an instance tried to reach and could not. A mod chose the address,
 * so it is only for showing.
 */
export const BlockedProgram = Schema.Struct({
	address: Schema.String,
	/** Its file name, or null when the App may not look at it. */
	name: Schema.NullOr(Schema.String),
	reason: BlockedReason,
})
export type BlockedProgram = typeof BlockedProgram.Type

/** How far a debug export got. It cannot be canceled once it is `finishing`. */
export const DebugExportProgress = Schema.Struct({
	...Progress.fields,
	stage: DebugExportStage,
})
export type DebugExportProgress = typeof DebugExportProgress.Type

export const LogLevel = Schema.Literals(['trace', 'debug', 'info', 'warn', 'error'])
export type LogLevel = typeof LogLevel.Type

/** The path is not a Java, or the Java could not run. */
export class NotJava extends Schema.TaggedError<NotJava>()('NotJava', {
	path: hostPath(),
	detail: Schema.String,
}) {}

/** A job could not read or write its files. */
export class JobFailed extends Schema.TaggedError<JobFailed>()('JobFailed', {
	detail: Schema.String,
}) {}

export const HostRpcs = RpcGroup.make(
	/** Answers before the engine starts. */
	Rpc.make('GetAppInfo', { success: AppInfo }),

	/** The update, now and after each change. Answers before the engine starts. */
	Rpc.make('WatchAppUpdate', { success: AppUpdate, stream: true }),
	/** Looks for a newer release. */
	Rpc.make('CheckForUpdate', { error: Schema.Union([UpdatesUnsupported, UpdateFailed]) }),
	/** Downloads the update a check found. `WatchAppUpdate` shows the progress. */
	Rpc.make('DownloadUpdate', { error: Schema.Union([UpdatesUnsupported, UpdateFailed]) }),
	/** Restarts the App, installing a downloaded update. */
	Rpc.make('RestartApp', {}),

	/** The checklist, now and after each step. */
	Rpc.make('WatchOnboarding', { success: Onboarding, stream: true }),
	/** Checks off creating an instance without creating one. */
	Rpc.make('SkipCreateInstanceOnboarding', {}),

	/** The links and files the App was asked to open and nothing took yet, now and after each change. */
	Rpc.make('WatchOpenRequests', { success: Schema.Array(PendingOpenRequest), stream: true }),
	/** Takes a request off the list. Only the caller that gets `true` acts on it. */
	Rpc.make('TakeOpenRequest', { payload: { id: Num.u64 }, success: Schema.Boolean }),

	Rpc.make('OpenAppFolder', { payload: { folder: AppFolder } }),
	/** Writes the page's log lines to the App's log, in order. */
	Rpc.make('LogFromWebview', {
		payload: {
			lines: Schema.Array(Schema.Struct({ level: LogLevel, message: Schema.String })),
		},
	}),
	/** Whether the network is metered, so large downloads can wait. */
	Rpc.make('CheckNetworkMetered', { success: Schema.Boolean }),

	/** The Java at a path the person chose. */
	Rpc.make('GetJavaAt', { payload: { path: hostPath() }, success: JavaVersion, error: NotJava }),
	/** Whether the path is a Java of this major version. */
	Rpc.make('TestJavaAt', {
		payload: { path: hostPath(), majorVersion: Num.u32 },
		success: Schema.Boolean,
	}),

	/** Where the data folder is, now and after each change of the settings. */
	Rpc.make('WatchAppDirectory', { success: AppDirectory, stream: true }),
	/**
	 * Keeps the data folder where it is: drops a pending move, or one that failed at start. Answers
	 * before the engine starts.
	 */
	Rpc.make('CancelDirectoryChange', {}),
	/** Forgets what was downloaded about content and game versions, so it is downloaded again. */
	Rpc.make('ClearCache', {}),
	/** Why instances cannot run sandboxed on this computer, or null when they can. */
	Rpc.make('GetSandboxUnavailableReason', { success: Schema.NullOr(Schema.String) }),
	/**
	 * What the sandbox refused the instance since it last started in one, or null when nobody looked:
	 * only Windows can say it.
	 */
	Rpc.make('GetBlockedPrograms', {
		payload: { instanceId: Schema.String },
		success: Schema.NullOr(Schema.Array(BlockedProgram)),
	}),

	/**
	 * Zips what helps find a problem to `path`, with accounts, addresses and passwords hidden: one
	 * instance's logs, configs and content list, or without one the App's logs and database. Ending
	 * the stream early cancels it and keeps nothing.
	 */
	Rpc.make('ExportDebugInfo', {
		payload: { path: hostPath(), instanceId: Schema.NullOr(Schema.String) },
		success: DebugExportProgress,
		error: JobFailed,
		stream: true,
	}),
	/** Downloads `url` to `path`. Ending the stream early cancels it and keeps nothing. */
	Rpc.make('SaveExternalFile', {
		payload: {
			url: Schema.String,
			path: hostPath(),
			headers: Schema.Record(Schema.String, Schema.String),
		},
		success: Progress,
		error: JobFailed,
		stream: true,
	}),
)
