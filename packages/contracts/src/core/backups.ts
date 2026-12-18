/** A server's backups: the queue of what is made or restored, and the backups it keeps. */
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup } from 'effect/rpc'

import { Nullable, NotFound, Num, Remote } from '../engine/shared'
import { dangerous, InvalidName, onServer, ServerBusy, ServerNotFound } from './shared'

export const OperationType = Schema.Literals(['create', 'restore'])
export type OperationType = typeof OperationType.Type

export const BackupUser = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
	avatarUrl: Schema.NullOr(Schema.String),
})
export type BackupUser = typeof BackupUser.Type

/** An operation queued or running. */
export const ActiveOperation = Schema.Struct({
	backupId: Schema.String,
	operationType: OperationType,
	operationId: Num.i64,
	scheduledFor: Schema.DateTimeUtc,
	startedAt: Schema.NullOr(Schema.DateTimeUtc),
	/** From 0 to 1 while it runs. */
	progress: Schema.NullOr(Schema.Number),
	/** Who started it. Null for the schedule and the Core's own backups. */
	user: Schema.NullOr(BackupUser),
})
export type ActiveOperation = typeof ActiveOperation.Type

export const BackupStatus = Schema.Literals(['pending', 'inProgress', 'error', 'done'])
export type BackupStatus = typeof BackupStatus.Type

export const OperationState = Schema.Literals([
	'pending',
	'ongoing',
	'completed',
	'cancelled',
	'failed',
])
export type OperationState = typeof OperationState.Type

export const BackupOperation = Schema.Struct({
	operationType: OperationType,
	operationId: Num.i64,
	state: OperationState,
	scheduledFor: Schema.DateTimeUtc,
	startedAt: Schema.NullOr(Schema.DateTimeUtc),
	completedAt: Schema.NullOr(Schema.DateTimeUtc),
	error: Schema.NullOr(Schema.String),
	/** It ended and nobody dismissed it yet. */
	shouldPrompt: Schema.Boolean,
	user: Schema.NullOr(BackupUser),
})
export type BackupOperation = typeof BackupOperation.Type

export const Backup = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	createdAt: Schema.DateTimeUtc,
	status: BackupStatus,
	/** Bytes of its file. Null until it is made. */
	size: Schema.NullOr(Num.u64),
	/** Made by the schedule, or before a pack update or a restore. */
	automated: Schema.Boolean,
	/** On scheduled backups that hold a slot: when later ones push it out. */
	rotatesAt: Schema.NullOr(Schema.DateTimeUtc),
	/** Its operations, newest first. */
	history: Schema.Array(BackupOperation),
})
export type Backup = typeof Backup.Type

export const BackupOptions = Schema.Struct({
	/** Slots for scheduled backups. 0 turns them off. */
	splitAutomatic: Num.u32,
	/** Slots for manual backups. */
	splitManual: Num.u32,
	/** Every slot. */
	limit: Num.u32,
	/** Hours between scheduled backups. */
	interval: Num.u32,
})
export type BackupOptions = typeof BackupOptions.Type

export const BackupsQueue = Schema.Struct({
	/** Operations queued or running, oldest first. */
	activeOperations: Schema.Array(ActiveOperation),
	/** Newest first. */
	backups: Schema.Array(Backup),
	options: BackupOptions,
	/** Null while scheduled backups are off. */
	nextAutoBackupAt: Schema.NullOr(Schema.DateTimeUtc),
	/** Manual backups that hold a slot. None can be made once this reaches `splitManual`. */
	manualCount: Num.u32,
	/** Scheduled backups that hold a slot. The oldest go once this passes `splitAutomatic`. */
	autoCount: Num.u32,
})
export type BackupsQueue = typeof BackupsQueue.Type

export const BackupOptionsChange = Schema.Struct({
	applied: Schema.Boolean,
	/** The scheduled backups the change deletes, or deleted once applied. */
	backupIds: Schema.Array(Schema.String),
})
export type BackupOptionsChange = typeof BackupOptionsChange.Type

/** Every manual slot holds a backup. Delete one first. */
export class BackupSlotsFull extends Schema.TaggedError<BackupSlotsFull>()('BackupSlotsFull', {
	serverId: Schema.String,
}) {
	override get message(): string {
		return 'Every backup slot is taken. Delete a backup first.'
	}
}

/** The disk has no room for another backup of the server. */
export class NoRoomForBackup extends Schema.TaggedError<NoRoomForBackup>()('NoRoomForBackup', {
	serverId: Schema.String,
}) {
	override get message(): string {
		return 'There is not enough free space on the Core for this backup.'
	}
}

/** The options asked for are out of range, such as more slots than the limit. */
export class InvalidBackupOptions extends Schema.TaggedError<InvalidBackupOptions>()(
	'InvalidBackupOptions',
	{ detail: Schema.String },
) {
	override get message(): string {
		return this.detail
	}
}

const backup = { serverId: Schema.String, backupId: Schema.String }
const operation = { serverId: Schema.String, operationId: Num.i64 }

export const CoreBackupRpcs = RpcGroup.make(
	/** The server's backups, options and queue now, then again after each change. */
	Rpc.make('WatchBackups', {
		payload: { serverId: Schema.String },
		success: BackupsQueue,
		error: Schema.Union(onServer),
		stream: true,
	}),
	/** Backs up the server as it is, hot when it runs, into a free manual slot. */
	Rpc.make('CreateBackup', {
		payload: { serverId: Schema.String, name: Schema.String },
		success: Schema.Struct({ backupId: Schema.String }),
		error: Schema.Union([...onServer, InvalidName, BackupSlotsFull, NoRoomForBackup]),
	}),
	/**
	 * Changes the slots or the interval. Keeping fewer scheduled backups than there are deletes the
	 * oldest: without `deleteExcess` that change is only described; with it, it is dangerous.
	 */
	Rpc.make('SetBackupOptions', {
		payload: {
			serverId: Schema.String,
			splitAutomatic: Nullable(Num.u32),
			splitManual: Nullable(Num.u32),
			/** Hourly at most, every 744 hours at least. */
			interval: Nullable(Num.u32),
			deleteExcess: Schema.Boolean,
		},
		success: BackupOptionsChange,
		error: Schema.Union([...dangerous, ServerNotFound, InvalidBackupOptions]),
	}),
	/** A backup being made or restored is refused as `backingUp`. */
	Rpc.make('DeleteBackups', {
		payload: { serverId: Schema.String, backupIds: Schema.Array(Schema.String) },
		error: Schema.Union([...dangerous, ServerNotFound, NotFound, ServerBusy]),
	}),
	Rpc.make('RenameBackup', {
		payload: { ...backup, name: Schema.String },
		error: Schema.Union([...onServer, NotFound, InvalidName]),
	}),
	/** Queues a restore over the stopped server's world, after a backup of it. */
	Rpc.make('RestoreBackup', {
		payload: backup,
		error: Schema.Union([...dangerous, ServerNotFound, NotFound, ServerBusy]),
	}),
	/** Queues a failed backup again. */
	Rpc.make('RetryBackup', {
		payload: backup,
		error: Schema.Union([...onServer, NotFound]),
	}),
	/** Stops showing an operation that ended. */
	Rpc.make('AckOperation', {
		payload: operation,
		error: Schema.Union([...onServer, NotFound]),
	}),
	/** Drops a queued operation; a cancelled backup goes with it. */
	Rpc.make('CancelOperation', {
		payload: operation,
		error: Schema.Union([...onServer, NotFound]),
	}),
).annotateRpcs(Remote, true)
