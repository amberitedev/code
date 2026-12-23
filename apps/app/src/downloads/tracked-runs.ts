import { type Cores } from '@amberite/client-runtime/core'
import { type Engine } from '@amberite/client-runtime/engine'
import { engineAt, feedKeys, Where } from '@amberite/client-runtime/instances'
import {
	Forbidden,
	type InstallPhaseId,
	SessionEnded,
	type WorkflowName,
	WorkflowRun,
} from '@amberite/contracts/engine'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { RpcClientError } from 'effect/rpc'
import { Query } from 'effect/ui'

/** A run with what its reports so far add up to. */
export const TrackedRun = Schema.Struct({
	run: WorkflowRun,
	/** How far the whole run is, from 0 to 1, not only its phase. It never goes back. */
	overall: Schema.Number,
	/** Bytes per second of what it downloads now. */
	rate: Schema.NullOr(Schema.Number),
	/** Seconds until that download is done. */
	eta: Schema.NullOr(Schema.Number),
})
export type TrackedRun = typeof TrackedRun.Type

type Stages = ReadonlyArray<readonly [InstallPhaseId, number]>

const instanceStages: Stages = [
	['preparing_instance', 2],
	['resolving_minecraft', 3],
	['resolving_loader', 3],
	['preparing_java', 12],
	['downloading_minecraft', 70],
	['running_loader_processors', 8],
	['finalizing', 2],
]

const packStages: Stages = [
	['preparing_instance', 1],
	['resolving_pack', 1],
	['downloading_pack_file', 5],
	['reading_pack_manifest', 1],
	['downloading_content', 60],
	['extracting_overrides', 7],
	['resolving_minecraft', 1],
	['resolving_loader', 1],
	['preparing_java', 5],
	['downloading_minecraft', 14],
	['running_loader_processors', 3],
	['finalizing', 1],
]

const copyStages: Stages = [
	['preparing_instance', 35],
	['resolving_minecraft', 2],
	['resolving_loader', 2],
	['preparing_java', 8],
	['downloading_minecraft', 45],
	['running_loader_processors', 7],
	['finalizing', 1],
]

/** How much of a run each of its phases is, in percent. */
const stages: Record<WorkflowName, Stages> = {
	CreateInstance: instanceStages,
	CreateModpackInstance: packStages,
	CreateSharedInstance: packStages,
	ImportInstance: copyStages,
	CopyInstance: copyStages,
	InstallExistingInstance: instanceStages,
	InstallPackToExistingInstance: packStages,
	ApplyShare: packStages,
	BulkUpdateContent: [
		['preparing_instance', 2],
		['resolving_pack', 3],
		['downloading_content', 90],
		['finalizing', 5],
	],
}

/** What a run's phase counts: a content download reports its bytes beside its files. */
export const countedProgress = ({ phase, progress }: WorkflowRun) =>
	phase === 'downloading_content' ? (progress?.secondary ?? progress) : progress

export const fractionOf = (run: WorkflowRun) => {
	const progress = countedProgress(run)
	return progress === null || progress.total <= 0
		? null
		: Math.max(0, Math.min(1, progress.current / progress.total))
}

const overallOf = (run: WorkflowRun, before: number) => {
	if (run.status._tag !== 'Running' || run.phase === 'rolling_back') return before
	if (run.phase === 'downloading_minecraft' && run.progress === null) return before
	const all = stages[run.workflow]
	const at = all.findIndex(([phase]) => phase === run.phase)
	const stage = all[at]
	if (stage === undefined) return before
	const done = all.slice(0, at).reduce((sum, [, weight]) => sum + weight, 0)
	return Math.max(before, Math.min(0.99, (done + stage[1] * (fractionOf(run) ?? 0)) / 100))
}

/** The bytes a run is downloading, when its phase counts bytes. */
const downloaded = (run: WorkflowRun) => {
	if (run.status._tag !== 'Running') return null
	switch (run.phase) {
		case 'downloading_content':
			return run.progress?.secondary ?? null
		case 'downloading_pack_file':
		case 'downloading_minecraft':
			return run.progress
		case 'preparing_java':
			return run.details.type === 'java' && run.details.step === 'downloading' ? run.progress : null
		default:
			return null
	}
}

/** A download that has not moved for this long has no rate to show. */
const STALLED_MS = 5000

interface Sample {
	readonly phase: InstallPhaseId
	readonly current: number
	readonly total: number
	readonly at: number
	readonly rate: number | null
}

const sampleOf = (run: WorkflowRun, before: Sample | null, now: number): Sample | null => {
	const progress = downloaded(run)
	if (progress === null || progress.total <= 0 || progress.current >= progress.total) return null
	const { current, total } = progress
	const { phase } = run
	if (
		before === null ||
		before.phase !== phase ||
		before.total !== total ||
		current < before.current
	)
		return { phase, current, total, at: now, rate: null }
	const elapsed = now - before.at
	if (current === before.current && elapsed >= STALLED_MS) return { ...before, rate: null }
	if (current === before.current || elapsed < 250) return before
	const rate = ((current - before.current) * 1000) / elapsed
	const smoothed =
		before.rate === null || elapsed >= STALLED_MS ? rate : before.rate * 0.6 + rate * 0.4
	return { phase, current, total, at: now, rate: smoothed }
}

interface Tracked {
	readonly overall: number
	readonly sample: Sample | null
}
export type Tracking = ReadonlyMap<string, Tracked>

/** Adds each run's latest report to what the ones before it said. */
export const track = (
	before: Tracking,
	runs: ReadonlyArray<WorkflowRun>,
	now: number,
): readonly [Tracking, ReadonlyArray<TrackedRun>] => {
	const next = new Map<string, Tracked>()
	const tracked = runs.map((run) => {
		const known = before.get(run.executionId)
		const sample = sampleOf(run, known?.sample ?? null, now)
		const overall = overallOf(run, known?.overall ?? 0)
		next.set(run.executionId, { overall, sample })
		const rate = sample?.rate ?? null
		return {
			run,
			overall,
			rate,
			eta: sample === null || rate === null ? null : (sample.total - sample.current) / rate,
		}
	})
	return [next, tracked]
}

/** The installs at `where` that have not finished, each with how far and how fast it goes. */
export class TrackedRuns extends Query.StreamService<TrackedRuns>()('downloads/TrackedRuns', {
	args: { where: Where },
	reactivityKeys: ({ where }) => feedKeys(where),
	success: Schema.Array(TrackedRun),
	error: Schema.Union([SessionEnded, Forbidden, RpcClientError.RpcClientError]),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where }) =>
					Stream.unwrap(Effect.map(engineAt(where), (engine) => engine.WatchWorkflows())).pipe(
						Stream.mapAccumEffect(
							(): Tracking => new Map(),
							(tracking, runs) =>
								Effect.map(Clock.currentTimeMillis, (now) => {
									const [next, tracked] = track(tracking, runs, now)
									return [next, [tracked]] as const
								}),
						),
						// An engine reports only changes, so a stalled download has to lose its rate here.
						Stream.switchMap((tracked) =>
							tracked.some(({ rate }) => rate !== null)
								? Stream.concat(
										Stream.make(tracked),
										Stream.fromEffect(
											Effect.as(
												Effect.sleep(STALLED_MS),
												tracked.map((each) => ({ ...each, rate: null, eta: null })),
											),
										),
									)
								: Stream.make(tracked),
						),
						Stream.provideContext(context),
					),
		),
	)
}
