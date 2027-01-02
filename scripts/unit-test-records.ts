// Vitest records the files each unit test loaded, and `--since-last-run` runs only the tests with one
// that changed since. It compares file times, which miss a file moved into place, and mean nothing in
// a checkout made a minute ago. So records are kept by content: a test keeps its record only while
// every file it loaded has the content it passed with, here or in the checkout that shared it.

import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { type Reads, unitTestReads } from './check-inputs.ts'

type Run = { readonly at: number; readonly deps: ReadonlyArray<number> }

/** Vitest's `dependencies.json`. Another version of it is not read, and then every test runs. */
type Records = {
	readonly version: number
	readonly projects: Readonly<
		Record<
			string,
			{
				readonly modules: ReadonlyArray<string>
				readonly config?: Run
				readonly files: Readonly<Record<string, Run>>
			}
		>
	>
}
const VERSION = 2

/** What the recorded tests ran with: a hash of what reaches them with no import, and each file. */
type Ran = { readonly setup: string; readonly blobs: Readonly<Record<string, string>> }

type Contents = ReadonlyMap<string, string>

/**
 * `records` without the tests that loaded a file whose content is not the one in `blobs`. `now` dates
 * the rest, for records made in another checkout.
 */
export function keepUnchanged(
	records: Records,
	blobs: Ran['blobs'],
	contents: Contents,
	now?: number,
): Records {
	const date = (run: Run): Run => (now === undefined ? run : { ...run, at: now })
	const projects = Object.entries(records.projects).map(([name, project]) => {
		const same = project.modules.map((file) => {
			const blob = blobs[file]
			return blob !== undefined && blob === contents.get(file)
		})
		const files = Object.entries(project.files).flatMap(([file, run]) =>
			run.deps.every((index) => same[index]) ? [[file, date(run)] as const] : [],
		)
		return [
			name,
			{
				...project,
				...(project.config && { config: date(project.config) }),
				files: Object.fromEntries(files),
			},
		] as const
	})
	return { version: records.version, projects: Object.fromEntries(projects) }
}

/** The records of one checkout, and the ones all of them share in `shared`. */
export function unitTestRecords(root: string, shared: string) {
	const ranFile = NodePath.join(root, '.data', 'unit-tests-ran.json')
	// Named for the hash of Vitest's empty cache key.
	const recordsFile = NodePath.join(
		root,
		'node_modules/.vite/vitest/da39a3ee5e6b4b0d3255bfef95601890afd80709/dependencies.json',
	)
	return {
		/** Also what a test loaded of a type that none usually does, such as `?raw` Rust. */
		reads(): Reads {
			const loaded = new Set(
				Object.values(readJson<Records>(recordsFile)?.projects ?? {}).flatMap(
					({ modules }) => modules,
				),
			)
			return (file) => (loaded.has(file) ? 'content' : unitTestReads(file))
		},
		/** Before the tests: leaves only records that still hold. With none, every test runs. */
		prepare(setup: string, contents: Contents): void {
			const ran = readJson<Ran>(ranFile)
			const own = readJson<Records>(recordsFile)
			if (own?.version === VERSION && ran?.setup === setup) {
				writeJson(recordsFile, keepUnchanged(own, ran.blobs, contents))
				return
			}
			const other = readJson<Ran & { readonly records: Records }>(shared)
			if (other?.records.version === VERSION && other.setup === setup) {
				writeJson(recordsFile, keepUnchanged(other.records, other.blobs, contents, Date.now()))
			} else NodeFS.rmSync(recordsFile, { force: true })
		},
		/**
		 * After them: what they ran with. Vitest runs a failed test again by itself, which another
		 * checkout would not know, so only a pass is shared.
		 */
		finish(setup: string, contents: Contents, passed: boolean): void {
			const records = readJson<Records>(recordsFile)
			if (records?.version !== VERSION) return
			const blobs = Object.fromEntries(
				Object.values(records.projects).flatMap(({ modules }) =>
					modules.flatMap((file) => {
						const blob = contents.get(file)
						return blob === undefined ? [] : [[file, blob] as const]
					}),
				),
			)
			writeJson(ranFile, { setup, blobs })
			if (!passed) return
			try {
				writeJson(shared, { setup, blobs, records })
			} catch {
				// Windows keeps a file another checkout is reading. That one shared its own.
			}
		},
	}
}

export function readJson<A>(file: string): A | undefined {
	try {
		return JSON.parse(NodeFS.readFileSync(file, 'utf8')) as A
	} catch {
		return undefined
	}
}

/** In one step, so another process never reads half a file. */
export function writeJson(file: string, value: unknown): void {
	NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
	const partial = `${file}.${process.pid}.partial`
	NodeFS.writeFileSync(partial, JSON.stringify(value))
	NodeFS.renameSync(partial, file)
}
