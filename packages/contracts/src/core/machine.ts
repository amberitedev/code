/**
 * The Core itself: the machine it runs on, its checks, its disk, the storage it lends the pool,
 * its own log, the Minecraft EULA, and updating it.
 */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { Nullable, Num, Remote } from '../engine/shared'
import { StoreUsage } from '../engine/store'
import { UpdateChannel } from '../settings'
import { dangerous, onServer, owner } from './shared'

export const Reach = Schema.Literals(['reachable', 'unverified', 'unreachable'])
export type Reach = typeof Reach.Type

export const ReachabilityCheck = Schema.Struct({
	/** Null when the test was not run or could not tell. */
	passed: Schema.NullOr(Schema.Boolean),
	text: Schema.String,
})
export type ReachabilityCheck = typeof ReachabilityCheck.Type

/** Whether players, or other people's Apps, can reach a port from the internet, and why not. */
export const ReachabilityReport = Schema.Struct({
	state: Reach,
	/** The cause in one line. */
	title: Schema.String,
	/** The one thing to do next, when there is something. */
	nextStep: Schema.NullOr(Schema.String),
	/** Each test, in order. */
	checks: Schema.Array(ReachabilityCheck),
	found: Schema.Array(Schema.String),
	/** Every step of the fix, `nextStep` first. */
	fix: Schema.Array(Schema.String),
	checkedAt: Schema.DateTimeUtc,
})
export type ReachabilityReport = typeof ReachabilityReport.Type

export const Machine = Schema.Struct({
	/** This machine's memory. Null when the OS does not say. */
	memoryMb: Schema.NullOr(Num.u64),
	/** The memory in use now, by anything. Null until the Core has measured it. */
	memoryUsedMb: Schema.NullOr(Num.u64),
	/** CPU threads. */
	cpus: Num.u32,
	/** The CPU in use now, as a percent of every thread. Null until measured. */
	cpuPercent: Schema.NullOr(Schema.Number),
	/** The memory every server together may use. */
	assignedMb: Num.u64,
	/** Set when the servers together may use more than the machine has. */
	warning: Schema.NullOr(Schema.String),
	/** Whether the Core's store can be reached from the internet, on its TCP port. */
	storeReachability: Schema.NullOr(ReachabilityReport),
})
export type Machine = typeof Machine.Type

export const CheckState = Schema.Literals(['ok', 'warn', 'fail', 'skip'])
export type CheckState = typeof CheckState.Type

export const CheckDetail = Schema.Struct({
	label: Schema.String,
	value: Schema.String,
})
export type CheckDetail = typeof CheckDetail.Type

export const DoctorCheck = Schema.Struct({
	/** One lowercase word that names the check, such as `pairing`. */
	name: Schema.String,
	state: CheckState,
	/** What was found, in one line. */
	summary: Schema.String,
	details: Schema.Array(CheckDetail),
	/** What to do about it, first step first. Empty when nothing is wrong. */
	fix: Schema.Array(Schema.String),
})
export type DoctorCheck = typeof DoctorCheck.Type

export const Doctor = Schema.Struct({
	/** The Core's port, which the firewall must let in: TCP and UDP. */
	port: Num.u16,
	/** Installed as a service. False for a Core someone runs by hand. */
	installed: Schema.Boolean,
	checks: Schema.Array(DoctorCheck),
})
export type Doctor = typeof Doctor.Type

export const ServerUsage = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	/** The world folders: the level `server.properties` names, its Nether and its End. */
	world: Num.u64,
	/** The rest of the server's folder, without the content it links to. */
	otherFiles: Num.u64,
	/** Everything in the server's backup folder. */
	backups: Num.u64,
	backupCount: Num.u64,
	/** When the oldest backup was made. Null without backups. */
	oldestBackup: Schema.NullOr(Schema.DateTimeUtc),
	/** Backups made more than 30 days ago, never the newest: `storage clean` removes these. */
	oldBackups: Num.u64,
	oldBackupIds: Schema.Array(Schema.String),
})
export type ServerUsage = typeof ServerUsage.Type

export const DiskUsage = Schema.Struct({
	/** The size of the disk the data folder is on. */
	total: Num.u64,
	free: Num.u64,
	servers: Schema.Array(ServerUsage),
	/** The mods, packs, game files and Java the servers link to, each file once. */
	content: StoreUsage,
	/** The shared files the store holds. */
	shared: Num.u64,
})
export type DiskUsage = typeof DiskUsage.Type

/** What the Core lends other people's shares, and what it holds. Change it with its settings. */
export const StorageStatus = Schema.Struct({
	enabled: Schema.Boolean,
	cap: Num.u64,
	egressCap: Num.u64,
	/** What the stored versions take, each object once. */
	used: Num.u64,
	/** Free on the store's disk. */
	free: Num.u64,
	/** Served today, UTC. */
	egressToday: Num.u64,
	/** Installed as a service. The pool places shares only on Cores that are. */
	service: Schema.Boolean,
	/** Versions the store holds. */
	versions: Num.u64,
})
export type StorageStatus = typeof StorageStatus.Type

export const Eula = Schema.Struct({
	url: Schema.String,
	/** Null until the owner accepts it. */
	acceptedAt: Schema.NullOr(Schema.DateTimeUtc),
})
export type Eula = typeof Eula.Type

export const CoreLogs = Schema.Struct({
	/** Oldest first. */
	lines: Schema.Array(Schema.String),
	/** Older lines were left out to keep to the number asked for. */
	more: Schema.Boolean,
})
export type CoreLogs = typeof CoreLogs.Type

export const FailedTrial = Schema.Literals([
	/** The OS would not run its binary. */
	'notStarted',
	/** It ran, and exited before it answered. */
	'exited',
	/** It ran, and never answered. */
	'noAnswer',
])
export type FailedTrial = typeof FailedTrial.Type

export const UpdateStatus = Schema.Struct({
	/** The running version. */
	version: Schema.String,
	/** Which release files this Core installs, such as `linux-x64`. Null where it cannot update. */
	target: Schema.NullOr(Schema.String),
	channel: UpdateChannel,
	autoUpdate: Schema.Boolean,
	/** The newest release on the channel, as of the last check. */
	latest: Schema.NullOr(Schema.String),
	/** `latest` is newer than the running version. */
	updateAvailable: Schema.Boolean,
	checkedAt: Schema.NullOr(Schema.DateTimeUtc),
	/** Why the last check failed. */
	checkError: Schema.NullOr(Schema.String),
	/** The version a rollback goes back to. */
	previous: Schema.NullOr(Schema.String),
	/**
	 * The last version that failed its trial here and was rolled back from. While it is the
	 * newest, `updateAvailable` is false and installing it needs `retry`.
	 */
	failed: Schema.NullOr(Schema.String),
	/** How `failed` failed. */
	failedReason: Schema.NullOr(FailedTrial),
})
export type UpdateStatus = typeof UpdateStatus.Type

export const Restarting = Schema.Struct({
	/** The version the Core restarts into. */
	version: Schema.String,
})
export type Restarting = typeof Restarting.Type

/** Why an update or a rollback cannot happen. */
export class UpdateUnavailable extends Schema.TaggedError<UpdateUnavailable>()(
	'UpdateUnavailable',
	{
		/** What the Core says, such as no newer release or no previous version. */
		detail: Schema.String,
	},
) {
	override get message(): string {
		return this.detail
	}
}

/** Reading the newest release, or installing it, failed. */
export class UpdateFailed extends Schema.TaggedError<UpdateFailed>()('UpdateFailed', {
	detail: Schema.String,
}) {
	override get message(): string {
		return `The update failed: ${this.detail}`
	}
}

export const CoreMachineRpcs = RpcGroup.make(
	Rpc.make('GetMachine', { success: Machine, error: Schema.Union(owner) }),
	/** Checks the Core's pairing, its link to the backend, its ports, Java and disk, now. */
	Rpc.make('GetDoctor', { success: Doctor, error: Schema.Union(owner) }),
	/** What takes up space on the Core's disk, measured now. */
	Rpc.make('GetDiskUsage', { success: DiskUsage, error: Schema.Union(owner) }),
	/**
	 * The bytes of one server's folder, measured now: its `world` and `otherFiles` in `DiskUsage`.
	 * A call while that server is measured gets the same answer.
	 */
	Rpc.make('GetServerStorage', {
		payload: { serverId: Schema.String },
		success: Num.u64,
		error: Schema.Union(onServer),
	}),
	Rpc.make('GetStorage', { success: StorageStatus, error: Schema.Union(owner) }),
	/** The end of the Core's own log, or its lines between two times. */
	Rpc.make('GetLogs', {
		payload: {
			/** The most lines, keeping the newest. At most 5000. 100 when left out. */
			lines: Nullable(Num.u32),
			from: Nullable(Schema.DateTimeUtc),
			to: Nullable(Schema.DateTimeUtc),
		},
		success: CoreLogs,
		error: Schema.Union(owner),
	}),
	Rpc.make('GetEula', { success: Eula, error: Schema.Union(owner) }),
	/** For every server on the Core. */
	Rpc.make('AcceptEula', { success: Eula, error: Schema.Union(owner) }),
)
	.merge(
		RpcGroup.make(
			/** The running version, the newest release and the update settings. */
			Rpc.make('GetUpdate', { success: UpdateStatus, error: Schema.Union(owner) }),
			/** Looks up the newest release now. Nothing released on the channel is unavailable. */
			Rpc.make('CheckForUpdate', {
				success: UpdateStatus,
				error: Schema.Union([...owner, UpdateUnavailable, UpdateFailed]),
			}),
			/**
			 * The Core restarts into the newest release right after answering. Its shape never
			 * changes, so an App can update a Core that speaks an older protocol.
			 */
			Rpc.make('InstallUpdate', {
				payload: {
					/** Install the channel's release even when it is older. Only the CLI may. */
					allowDowngrade: Nullable(Schema.Boolean),
					/** Install it even when it already failed its trial here. */
					retry: Nullable(Schema.Boolean),
				},
				success: Restarting,
				error: Schema.Union([...dangerous, UpdateUnavailable, UpdateFailed]),
			}),
			/** Back to the previous version, with the database from before the update. */
			Rpc.make('RollBack', {
				success: Restarting,
				error: Schema.Union([...dangerous, UpdateUnavailable]),
			}),
		),
	)
	.annotateRpcs(Remote, true)
