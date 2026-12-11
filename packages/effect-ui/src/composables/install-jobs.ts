import type { InstallJobSnapshot } from '@amberite/contracts/engine'
import { ApiCallError } from '@amberite/shared/errors'
import { Schema } from 'effect'
import { Query } from 'effect/ui'

export const unfinishedJob = (job: InstallJobSnapshot) =>
	job.status === 'queued' || job.status === 'running'

/**
 * The jobs after a listing of the host's unfinished jobs, as after a resync: the finished ones
 * already seen stay, the unfinished ones are replaced.
 */
export const listedInstallJobs = (
	jobs: ReadonlyArray<InstallJobSnapshot>,
	listed: ReadonlyArray<InstallJobSnapshot>,
	instanceId: string,
) =>
	sortJobs([
		...jobs.filter((job) => !unfinishedJob(job)),
		...listed.filter((job) => job.instance_id === instanceId),
	])

/** The jobs after the host's `install_job` event for `job`. */
export const recordInstallJob = (
	jobs: ReadonlyArray<InstallJobSnapshot>,
	job: InstallJobSnapshot,
	instanceId: string,
) =>
	job.instance_id === instanceId
		? sortJobs([...jobs.filter((each) => each.job_id !== job.job_id), job])
		: jobs

const sortJobs = (jobs: ReadonlyArray<InstallJobSnapshot>) =>
	[...jobs].sort((a, b) => a.created.localeCompare(b.created))

/** The job running or waiting now. */
export const activeInstallJob = (jobs: ReadonlyArray<InstallJobSnapshot>) =>
	jobs.findLast(unfinishedJob) ?? null

/** The last job that ended, when it failed. */
export const failedInstallJob = (jobs: ReadonlyArray<InstallJobSnapshot>) => {
	const last = jobs.findLast((job) => !unfinishedJob(job))
	return last?.status === 'failed' || last?.status === 'interrupted' ? last : null
}

/**
 * An instance's install jobs on its host, oldest first, from the engine's job list and its
 * `install_job` events (`useInstallJobs`). The server panel shows a server's install progress
 * from it; the App shows every instance's jobs at once in its download manager instead. `core` is
 * the Core of a server, null for an instance on this computer.
 *
 * The App provides the layer: `followEvents` over `ListInstallJobs` (`include_finished: false`),
 * folding with `listedInstallJobs` and `recordInstallJob`.
 */
export class InstallJobs extends Query.StreamService<InstallJobs>()('instances/InstallJobs', {
	args: { core: Schema.NullOr(Schema.String), instanceId: Schema.String },
	success: Schema.declare((input: unknown): input is ReadonlyArray<InstallJobSnapshot> =>
		Array.isArray(input),
	),
	error: ApiCallError,
}) {}
