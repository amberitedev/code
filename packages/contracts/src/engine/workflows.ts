/**
 * Installs as Effect workflows, which the engine runs and stores: a run the App's closing stops
 * continues when it opens again. A failed run waits, so the caller resumes it or cancels it.
 * `WorkflowProxy` makes each workflow's calls, and `WorkflowRpcs` adds watching and cancelling,
 * which Effect leaves to the app.
 */
import { WorkflowAnnotations } from '@rsfx/effect'
import * as Schema from 'effect/Schema'
import { Rpc, RpcGroup, RpcMiddleware } from 'effect/rpc'
import { Workflow, WorkflowProxy } from 'effect/workflow'

import { IconConfig } from '../icons'
import {
	ImportLauncherType,
	InstallPhaseDetails,
	InstallPhaseId,
	InstallProgress,
} from './installs'
import { ServerProjectLink } from './instances'
import {
	EngineFailureKind,
	Forbidden,
	hostPath,
	ModLoader,
	Num,
	Remote,
	SessionEnded,
} from './shared'

/** A step of an install failed. The run waits until it is resumed or cancelled. */
export class InstallFailed extends Schema.TaggedError<InstallFailed>()('InstallFailed', {
	phase: InstallPhaseId,
	kind: EngineFailureKind,
	cause: Schema.Defect(),
}) {
	override get message(): string {
		return `The install stopped at its ${this.phase.replaceAll('_', ' ')} step.`
	}
}

/** The instance's game is open, or the server runs, so what changes its files was not started. */
export class InstanceRunning extends Schema.TaggedError<InstanceRunning>()('InstanceRunning', {
	instanceId: Schema.String,
	isServer: Schema.Boolean,
}) {
	override get message(): string {
		return this.isServer
			? 'Stop the server first.'
			: 'Close the game before installing this instance.'
	}
}

/**
 * An earlier run on the instance failed and waits, so another was not started: retrying or
 * cancelling the earlier one puts its backup back, over what the other changed.
 */
export class EarlierInstallFailed extends Schema.TaggedError<EarlierInstallFailed>()(
	'EarlierInstallFailed',
	{ instanceId: Schema.String },
) {
	override get message(): string {
		return 'An earlier install of this instance failed. Retry or cancel it first.'
	}
}

/** The caller may use the whole engine, as its owner does. */
export class HostAccess extends RpcMiddleware.Service<HostAccess>()('amberite/engine/HostAccess', {
	error: Schema.Union([SessionEnded, Forbidden]),
}) {}

/**
 * How every install runs: a failure waits for a resume or a cancel, and so does a defect or a
 * cleanup that failed, instead of ending the install with what it made left behind.
 */
const install = <
	Tag extends string,
	Payload extends Workflow.AnyStructSchema,
	Success extends Schema.Top,
	Error extends Schema.Top,
>(
	workflow: Workflow.Workflow<Tag, Payload, Success, Error>,
) =>
	workflow
		.annotate(Workflow.SuspendOnFailure, true)
		.annotate(Workflow.CaptureDefects, false)
		.annotate(WorkflowAnnotations.SuspendOnCompensationFailure, true)

/** A new instance with Minecraft and its loader installed. Cancelling it deletes the instance. */
export const CreateInstance = install(
	Workflow.make('CreateInstance', {
		payload: {
			/** The caller picks it, as `local:` and a UUID, so a repeated call joins the same run. */
			instanceId: Schema.String,
			name: Schema.String,
			gameVersion: Schema.String,
			loader: ModLoader,
			loaderVersion: Schema.NullOr(Schema.String),
			iconPath: Schema.NullOr(hostPath()),
			iconConfig: Schema.NullOr(IconConfig),
			/** The server project it plays, set as it is made so the install keeps it. */
			link: Schema.NullOr(ServerProjectLink),
		},
		error: InstallFailed,
		idempotencyKey: ({ instanceId }) => instanceId,
	}),
)

/** Where a modpack comes from: a Modrinth version, or an `.mrpack` file on the host. */
export const PackLocation = Schema.TaggedUnion({
	FromVersionId: {
		projectId: Schema.String,
		versionId: Schema.String,
		title: Schema.String,
		iconUrl: Schema.NullOr(Schema.String),
	},
	FromFile: { path: hostPath() },
})
export type PackLocation = typeof PackLocation.Type

/** A new instance with a modpack, its loader and Minecraft installed. Cancelling it deletes the instance. */
export const CreateModpackInstance = install(
	Workflow.make('CreateModpackInstance', {
		payload: {
			/** As `CreateInstance`'s. */
			instanceId: Schema.String,
			location: PackLocation,
			/** As `CreateInstance`'s. */
			link: Schema.NullOr(ServerProjectLink),
		},
		error: InstallFailed,
		idempotencyKey: ({ instanceId }) => instanceId,
	}),
)

/**
 * A new instance with the latest version of a share the caller can see, as a member or as its
 * owner on a new device. Cancelling it deletes the instance.
 */
export const CreateSharedInstance = install(
	Workflow.make('CreateSharedInstance', {
		payload: {
			/** As `CreateInstance`'s. */
			instanceId: Schema.String,
			sharedInstanceId: Schema.String,
			/** The version the caller was shown. With another one by now, nothing is made. */
			version: Schema.optionalKey(Num.i32),
			name: Schema.String,
			managerId: Schema.NullOr(Schema.String),
			serverManagerName: Schema.NullOr(Schema.String),
			serverManagerIconUrl: Schema.NullOr(Schema.String),
			instanceIconUrl: Schema.NullOr(Schema.String),
			instanceIconConfig: Schema.NullOr(IconConfig),
		},
		error: InstallFailed,
		idempotencyKey: ({ instanceId }) => instanceId,
	}),
)

/** A new instance copied from another launcher's instance. Cancelling it deletes the instance. */
export const ImportInstance = install(
	Workflow.make('ImportInstance', {
		payload: {
			/** As `CreateInstance`'s. */
			instanceId: Schema.String,
			launcherType: ImportLauncherType,
			/** The other launcher's folder. */
			basePath: hostPath(),
			/** The instance's folder in it, which also names the new instance. */
			instanceFolder: Schema.String,
		},
		error: InstallFailed,
		idempotencyKey: ({ instanceId }) => instanceId,
	}),
)

/** A copy of an instance, its files included. Cancelling it deletes the copy. */
export const CopyInstance = install(
	Workflow.make('CopyInstance', {
		payload: {
			/** As `CreateInstance`'s. */
			instanceId: Schema.String,
			sourceInstanceId: Schema.String,
			/** The copy's name, usually the source's. */
			name: Schema.String,
		},
		error: InstallFailed,
		idempotencyKey: ({ instanceId }) => instanceId,
	}),
)

/**
 * Installs Minecraft for an instance that exists, or reinstalls it with `force`. Cancelling it
 * puts back the instance's install stage, not its files: running it again is the repair.
 */
export const InstallExistingInstance = install(
	Workflow.make('InstallExistingInstance', {
		payload: {
			/** A UUID the caller makes, reused only to retry the same request. */
			runId: Schema.String,
			instanceId: Schema.String,
			force: Schema.Boolean,
		},
		error: InstallFailed,
		idempotencyKey: ({ runId }) => runId,
	}),
)

/**
 * Installs a modpack over an instance that exists, which then follows it. Cancelling it puts back
 * what the install can change from a backup taken first, which leaves out the instance's worlds.
 */
export const InstallPackToExistingInstance = install(
	Workflow.make('InstallPackToExistingInstance', {
		payload: {
			/** As `InstallExistingInstance`'s. */
			runId: Schema.String,
			instanceId: Schema.String,
			location: PackLocation,
		},
		error: InstallFailed,
		idempotencyKey: ({ runId }) => runId,
	}),
)

/** Which version of a share `ApplyShare` applies. */
export const ShareVersion = Schema.TaggedUnion({
	/** The latest of the instance's own share. */
	Latest: {},
	/** A version its owner kept, to put back. */
	Kept: { version: Num.i32 },
	/** The latest of another instance's share, which a server follows as one more member. */
	Followed: { sharedInstanceId: Schema.String },
})
export type ShareVersion = typeof ShareVersion.Type

/**
 * Applies a version of a share to an instance. Cancelling it puts back what the update can change
 * from a backup taken first.
 */
export const ApplyShare = install(
	Workflow.make('ApplyShare', {
		payload: {
			/** As `InstallExistingInstance`'s. */
			runId: Schema.String,
			instanceId: Schema.String,
			share: ShareVersion,
		},
		error: InstallFailed,
		idempotencyKey: ({ runId }) => runId,
	}),
)

/** One project to move to another version. */
export const ContentUpdate = Schema.Struct({
	projectPath: Schema.String,
	versionId: Schema.String,
})

/**
 * Updates projects of an installed instance to the versions chosen, adding the dependencies the
 * new versions need. Cancelling it puts back the content folders from a backup taken first.
 */
export const BulkUpdateContent = install(
	Workflow.make('BulkUpdateContent', {
		payload: {
			/** As `InstallExistingInstance`'s. */
			runId: Schema.String,
			instanceId: Schema.String,
			/** At least one. */
			updates: Schema.Array(ContentUpdate),
		},
		error: InstallFailed,
		idempotencyKey: ({ runId }) => runId,
	}),
).annotate(Remote, true)

/**
 * A workflow's call and its `Discard`, as `WorkflowProxy` makes them, also failing with
 * `InstanceRunning` and `EarlierInstallFailed`: a run on an instance that exists is refused before
 * it starts while the instance's game or server runs or an earlier run on it failed and waits.
 */
const refusedWhileBusy = <
	Tag extends string,
	Payload extends Workflow.AnyStructSchema,
	Success extends Schema.Top,
	Error extends Schema.Top,
>(
	workflow: Workflow.Workflow<Tag, Payload, Success, Error>,
) =>
	[
		Rpc.make(workflow._tag, {
			payload: workflow.payloadSchema,
			success: workflow.successSchema,
			error: Schema.Union([workflow.errorSchema, InstanceRunning, EarlierInstallFailed]),
		}).annotateMerge(workflow.annotations),
		Rpc.make(`${workflow._tag}Discard`, {
			payload: workflow.payloadSchema,
			success: Schema.String,
			error: Schema.Union([InstanceRunning, EarlierInstallFailed]),
		}).annotateMerge(workflow.annotations),
	] as const

/**
 * A workflow's `Resume`, as `WorkflowProxy` makes it, marked `Remote`: a Core's owner on another
 * device retries a failed install on a server. The workflow's own call stays local, since a pack
 * can come from a path.
 */
const remoteResume = <
	Tag extends string,
	Payload extends Workflow.AnyStructSchema,
	Success extends Schema.Top,
	Error extends Schema.Top,
>(
	workflow: Workflow.Workflow<Tag, Payload, Success, Error>,
) =>
	Rpc.make(`${workflow._tag}Resume`, { payload: { executionId: Schema.String } })
		.annotateMerge(workflow.annotations)
		.annotate(Remote, true)

/** Each install's call, its `Discard` and its `Resume`. */
export const InstallWorkflowRpcs = WorkflowProxy.toRpcGroup([
	CreateInstance,
	CreateModpackInstance,
	CreateSharedInstance,
	ImportInstance,
	CopyInstance,
	InstallExistingInstance,
	InstallPackToExistingInstance,
	ApplyShare,
	BulkUpdateContent,
])
	.omit(
		'InstallExistingInstance',
		'InstallExistingInstanceDiscard',
		'InstallPackToExistingInstance',
		'InstallPackToExistingInstanceDiscard',
		'ApplyShare',
		'ApplyShareDiscard',
		'BulkUpdateContent',
		'BulkUpdateContentDiscard',
		'InstallExistingInstanceResume',
		'InstallPackToExistingInstanceResume',
		'ApplyShareResume',
		'BulkUpdateContentResume',
	)
	.add(
		...refusedWhileBusy(InstallExistingInstance),
		...refusedWhileBusy(InstallPackToExistingInstance),
		...refusedWhileBusy(ApplyShare),
		...refusedWhileBusy(BulkUpdateContent),
		remoteResume(InstallExistingInstance),
		remoteResume(InstallPackToExistingInstance),
		remoteResume(ApplyShare),
		remoteResume(BulkUpdateContent),
	)
	.middleware(HostAccess)

export const WorkflowName = Schema.Literals([
	CreateInstance._tag,
	CreateModpackInstance._tag,
	CreateSharedInstance._tag,
	ImportInstance._tag,
	CopyInstance._tag,
	InstallExistingInstance._tag,
	InstallPackToExistingInstance._tag,
	ApplyShare._tag,
	BulkUpdateContent._tag,
])
export type WorkflowName = typeof WorkflowName.Type

export const WorkflowStatus = Schema.TaggedUnion({
	Running: {},
	/** Waiting for a resume, which runs the failed step again, or a cancel. */
	Failed: { error: InstallFailed },
})
export type WorkflowStatus = typeof WorkflowStatus.Type

/** A run that has not finished, as the download manager shows it. */
export const WorkflowRun = Schema.Struct({
	executionId: Schema.String,
	workflow: WorkflowName,
	/** Null until the run knows its instance. */
	instanceId: Schema.NullOr(Schema.String),
	/** Empty, with no icon, for a run on an instance that exists: show the instance's own. */
	title: Schema.String,
	icon: Schema.NullOr(hostPath('omittedRemotely')),
	status: WorkflowStatus,
	phase: InstallPhaseId,
	details: InstallPhaseDetails,
	progress: Schema.NullOr(InstallProgress),
})
export type WorkflowRun = typeof WorkflowRun.Type

export class WorkflowRunNotFound extends Schema.TaggedError<WorkflowRunNotFound>()(
	'WorkflowRunNotFound',
	{ executionId: Schema.String },
) {
	override get message(): string {
		return 'That install has already finished.'
	}
}

export const WorkflowRpcs = RpcGroup.make(
	/** Every run that has not finished, now and again after each change, until the session ends. */
	Rpc.make('WatchWorkflows', {
		success: Schema.Array(WorkflowRun),
		error: SessionEnded,
		stream: true,
	}).annotate(Remote, true),
	/** Stops the run, even mid-download, and undoes what it did. */
	Rpc.make('CancelWorkflow', {
		payload: { executionId: Schema.String },
		error: WorkflowRunNotFound,
	}).annotate(Remote, true),
).middleware(HostAccess)
