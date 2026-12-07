import type { InstallJobSnapshot } from '@amberite/contracts/engine'
import { Schema } from 'effect'

export const ServerPlatform = Schema.Literals([
	'vanilla',
	'fabric',
	'quilt',
	'forge',
	'neoforge',
	'paper',
])
export type ServerPlatform = typeof ServerPlatform.Type

/** What the panel says is being installed, when it started the install itself. */
export const ServerInstallationKey = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('platform'),
		platform: ServerPlatform,
		platform_version: Schema.String,
		game_version: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('modrinth_modpack'),
		project_id: Schema.String,
		version_id: Schema.String,
	}),
	Schema.Struct({ type: Schema.Literal('local_modpack'), filename: Schema.String }),
	Schema.Struct({ type: Schema.Literal('unknown') }),
])
export type ServerInstallationKey = typeof ServerInstallationKey.Type

export type ServerInstallationState = {
	id: string
	key: ServerInstallationKey
	status: 'pending' | 'installing' | 'complete' | 'failed'
	/** 0 to 100, or null while not known. */
	progress: number | null
	error: string | null
	/** `optimistic` until the Core's install job starts, `job` after. */
	source: 'optimistic' | 'job'
}

function percent(job: InstallJobSnapshot) {
	const progress = job.progress
	return progress && progress.total > 0
		? Math.floor((progress.current / progress.total) * 100)
		: null
}

/**
 * The installation a server shows: the install job its Core runs now, or the last one that failed
 * until it is dismissed, or the one the panel just started, before the Core's job starts
 * (`useServerInstallationTracker`).
 *
 * The caller keeps `optimistic` (what it began) and `dismissed` (failed job ids) in its Model, and
 * clears `optimistic` once the active job it started ends, as the old watch on the job id did.
 */
export function serverInstallation({
	active,
	failed,
	optimistic,
	dismissed,
}: {
	readonly active: InstallJobSnapshot | null
	readonly failed: InstallJobSnapshot | null
	readonly optimistic: ServerInstallationKey | null
	readonly dismissed: ReadonlyArray<string>
}): ServerInstallationState | null {
	const key = optimistic ?? { type: 'unknown' as const }
	if (active)
		return {
			id: active.job_id,
			key,
			status: active.status === 'queued' ? 'pending' : 'installing',
			progress: percent(active),
			error: null,
			source: 'job',
		}
	if (optimistic)
		return {
			id: 'optimistic',
			key,
			status: 'pending',
			progress: null,
			error: null,
			source: 'optimistic',
		}
	if (failed && !dismissed.includes(failed.job_id))
		return {
			id: failed.job_id,
			key,
			status: 'failed',
			progress: null,
			error: failed.error?.message ?? failed.status,
			source: 'job',
		}
	return null
}

/** Installing now, or about to. */
export const isInstallationBlocking = (installation: ServerInstallationState | null) =>
	installation?.status === 'pending' || installation?.status === 'installing'
