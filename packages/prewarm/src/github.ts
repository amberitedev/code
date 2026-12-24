import * as NodeChildProcess from 'node:child_process'
import * as NodeUtil from 'node:util'

import { type ProgramBuild, programKey } from './programs.ts'
import { git, log } from './util.ts'

const POLL_MS = 10_000
/** How long a push's run may take to show up before one is asked for. */
const RUN_APPEARS_MS = 30_000
/** Unanswered questions in a row before giving up on `gh`. */
const GH_TRIES = 3

type Keyed = Pick<ProgramBuild, 'cargoArgs' | 'env' | 'inputs'>
type Run = {
	readonly conclusion: string | null
	readonly head_sha: string
	readonly html_url: string
	readonly id: number
	readonly status: string
}

/** Whether Cargo runs here, not on GitHub, which builds the App and Core for Windows alone. */
export const compilesHere = (local: boolean | undefined) => local || process.platform !== 'win32'

/** Asks `gh`, or `undefined` when it is missing, signed out or offline. */
async function gh(worktree: string, args: ReadonlyArray<string>): Promise<string | undefined> {
	const run = NodeUtil.promisify(NodeChildProcess.execFile)
	try {
		const options = { cwd: worktree, maxBuffer: 256 * 1024 * 1024, windowsHide: true }
		return (await run('gh', [...args], { ...options, timeout: 60_000 })).stdout
	} catch {
		return undefined
	}
}

/** The newest runs of a workflow at commits `head` is built on, or that `main` has. */
async function runsFor(
	worktree: string,
	workflow: string,
	head: string,
): Promise<ReadonlyArray<Run> | undefined> {
	const listed = await gh(worktree, [
		'api',
		`repos/{owner}/{repo}/actions/workflows/${workflow}/runs?per_page=50`,
	])
	if (listed === undefined) return undefined
	const { workflow_runs: runs } = JSON.parse(listed) as { workflow_runs: ReadonlyArray<Run> }
	const commits = git(['rev-list', '--max-count=5000', head, 'origin/main'], worktree)
	const within = new Set(commits.split(/\r?\n/))
	return runs.filter((run) => within.has(run.head_sha))
}

const isCommitted = (worktree: string, build: Keyed) =>
	programKey(worktree, build) === programKey(worktree, build, 'HEAD')

/** A pushed branch that ends at `HEAD`, as a run asked for builds the end of its branch. */
function pushedBranch(worktree: string): string | undefined {
	const format = '--format=%(refname:lstrip=3)'
	const branches = git(['branch', '--remotes', '--points-at', 'HEAD', format], worktree)
	return branches.split(/\r?\n/).find((name) => name && name !== 'HEAD')
}

/** Prints what a failed run's Rust steps said, without what compiled and passed. */
async function printFailure(worktree: string, run: Run, job?: number): Promise<void> {
	const said = await gh(worktree, [
		'run',
		'view',
		...(job === undefined ? [String(run.id)] : ['--job', String(job)]),
		'--log-failed',
	])
	// gh spells the escape character out as `^[`.
	const lines = NodeUtil.stripVTControlCharacters((said ?? '').replaceAll('^[', '\u001b'))
		.split(/\r?\n/)
		// `<job>\t<step>\t<time> <line>`
		.map((line) =>
			line
				.split('\t')
				.slice(2)
				.join('\t')
				.replace(/^\S+Z ?/, ''),
		)
		.filter(
			(line) =>
				!/^(?:\[build\] )?\s*(?:Compiling|Checking|Fresh|Downloaded|Running) |^test .* ok$|^test result: ok|^running \d+ tests?$|^$/.test(
					line,
				),
		)
	// A step's log opens with its command and environment.
	const opened = lines.indexOf('##[endgroup]')
	process.stderr.write(
		`${lines
			.slice(opened + 1)
			.slice(-200)
			.join('\n')}\n`,
	)
	log(
		'error',
		`GitHub's run of this Rust failed: ${run.html_url} (if that was not the code: gh run rerun ${run.id} --failed)`,
	)
}

function sayMissing(why: string, locally: string): void {
	log(
		'error',
		`GitHub builds the Rust, and does not have this checkout's: ${why}. Commit and push, then run this again, or ${locally}.`,
	)
}

/**
 * Waits until GitHub is `done` with a run of `workflow` that `matches` this checkout's Rust, asking
 * for one when a push started none. `undefined` when there will be none, after saying why.
 */
async function awaitRun(
	worktree: string,
	build: Keyed,
	{
		workflow,
		locally,
		matches,
		done,
		inputs = () => [],
		stopped = () => false,
	}: {
		readonly workflow: string
		/** How to compile here instead. */
		readonly locally: string
		readonly matches: (run: Run) => boolean
		readonly done: (run: Run) => boolean | Promise<boolean>
		/** What a run asked for takes, given the branch. */
		readonly inputs?: (branch: string) => ReadonlyArray<string>
		readonly stopped?: () => boolean
	},
): Promise<Run | undefined> {
	// Kept, as an amend or another branch may replace it during the wait.
	const head = git(['rev-parse', 'HEAD'], worktree)
	let since = Date.now()
	let unanswered = 0
	let asked = false
	let said = false
	while (!stopped()) {
		const runs = await runsFor(worktree, workflow, head)
		unanswered = runs ? 0 : unanswered + 1
		if (unanswered === GH_TRIES) {
			log(
				'error',
				`GitHub builds the Rust, and gh cannot reach it: try gh auth status, or ${locally}.`,
			)
			return undefined
		}
		const run = runs?.find((run) => run.conclusion !== 'cancelled' && matches(run))
		if (run) {
			if (await done(run)) return run
			if (!said) log('info', `waiting for GitHub to build this Rust: ${run.html_url}`)
			said = true
		} else if (runs) {
			if (git(['rev-parse', 'HEAD'], worktree) !== head) {
				log('error', 'this checkout moved to another commit during the wait: run this again.')
				return undefined
			}
			const branch = isCommitted(worktree, build) ? pushedBranch(worktree) : undefined
			if (!branch) {
				const why = isCommitted(worktree, build)
					? 'no branch there ends at its commit'
					: 'its edits are not committed'
				sayMissing(why, locally)
				return undefined
			}
			if (Date.now() - since > RUN_APPEARS_MS) {
				const ask = ['workflow', 'run', workflow, '--ref', branch, ...inputs(branch)]
				if (!asked) log('info', `asking GitHub to run ${workflow} on ${branch}`)
				if (asked || (await gh(worktree, ask)) === undefined) {
					log(
						'error',
						`GitHub did not start ${workflow} on ${branch}: run it there, or ${locally}.`,
					)
					return undefined
				}
				asked = true
				since = Date.now()
			}
		}
		await new Promise((resolve) => setTimeout(resolve, POLL_MS))
	}
	return undefined
}

export const BUILD_HERE =
	'compile on this computer anyway: node scripts/dev-runner.ts build --local'

/** Waits for GitHub to build the programs with this key. False when it did not, after saying why. */
export async function awaitPrograms(
	worktree: string,
	build: ProgramBuild,
	key: string,
	stopped: () => boolean,
): Promise<boolean> {
	const keys = new Map<string, string | undefined>()
	const keyAt = (commit: string) => {
		if (!keys.has(commit)) {
			try {
				keys.set(commit, programKey(worktree, build, commit))
			} catch {
				// It names an rsfx commit that is not here.
				keys.set(commit, undefined)
			}
		}
		return keys.get(commit)
	}
	const run = await awaitRun(worktree, build, {
		workflow: 'dev-programs.yml',
		locally: BUILD_HERE,
		matches: (run) => keyAt(run.head_sha) === key,
		done: (run) => run.status === 'completed',
		stopped,
	})
	if (!run) return false
	if (run.conclusion === 'success') return true
	await printFailure(worktree, run)
	return false
}

/**
 * Waits for the Rust job of CI at this checkout's commit: rustfmt, Clippy and every crate's tests.
 * Whether it passed.
 */
export async function awaitChecks(worktree: string, build: Keyed): Promise<boolean> {
	const locally = 'add --local to compile on this computer anyway'
	if (!isCommitted(worktree, build)) {
		sayMissing('its edits are not committed', locally)
		return false
	}
	const head = git(['rev-parse', 'HEAD'], worktree)
	type Job = Pick<Run, 'conclusion' | 'id' | 'status'> & { readonly name: string }
	let rust: Job | undefined
	let passed = false
	const run = await awaitRun(worktree, build, {
		workflow: 'ci.yml',
		locally,
		matches: (run) => run.head_sha === head,
		done: async ({ id, status }) => {
			const listed = await gh(worktree, ['api', `repos/{owner}/{repo}/actions/runs/${id}/jobs`])
			if (listed === undefined) return false
			const { jobs } = JSON.parse(listed) as { jobs: ReadonlyArray<Job> }
			rust = jobs.find((job) => job.name === 'Rust' && job.status === 'completed')
			// Skipped when the branch changes no Rust, but also when looking at its changes failed.
			const looked = jobs.some((job) => job.name === 'Changes' && job.conclusion === 'success')
			passed = rust?.conclusion === 'success' || (rust?.conclusion === 'skipped' && looked)
			// gh has no log of a failed job before its whole run is over.
			return passed || status === 'completed'
		},
		inputs: (branch) => ['-f', `ref=${branch}`],
	})
	if (!run) return false
	const conclusion = rust?.conclusion ?? 'did not run'
	if (rust && conclusion === 'failure') await printFailure(worktree, run, rust.id)
	else log(passed ? 'info' : 'error', `GitHub's Rust checks: ${conclusion} (${run.html_url})`)
	return passed
}
