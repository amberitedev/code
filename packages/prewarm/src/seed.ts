import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { copyFiles } from './copy-files.ts'
import { localCrates, submodules } from './crates.ts'
import { WRAPPER } from './rustc-wrapper.ts'
import { git, gitBeside, isRecord, log, processIsRunning, programFile, samePath } from './util.ts'

// In a checkout's build output: rewritten as each Cargo run starts, and one `<name>.<pid>.<id>`
// file per Cargo run in progress. Another checkout copies the output only while neither changes.
export const CARGO_STARTED = 'cargo-started'
export const CARGO_RUNNING = 'cargo-running'
// What a new build output takes from another, by its place in `target/dev`: every crate it
// compiled, and rsfx's cache, which holds the generated Rust the rsfx crate compiles in and the
// requests file its build script watches.
const SEEDED_FOLDERS = ['debug/deps', 'debug/build', 'debug/.fingerprint', 'rsfx']
// rustc's incremental data, which `rustc-wrapper.rs` keeps independent of the folder.
const INCREMENTAL = 'debug/incremental'
// Each crate has data per way it was compiled: built, checked, or under Clippy, each with or without
// its tests. Other features and lockfiles leave more behind, which nothing removes.
const INCREMENTAL_KINDS = 6
// How long a new build output waits for a closer checkout to finish compiling: about what each
// crate the next one leaves to compile would cost, or with no other to copy, what every crate would.
const CLOSER_WAIT_MS_PER_CRATE = 10_000
const ONLY_WAIT_MS = 45 * 60_000
// A checkout that built the App and Core compiled every crate they use, build-time ones such as
// tauri-codegen included. One that only ran a crate's tests leaves those to compile.
// Found in `deps`, which a copy brings: one that then only ran tests still has them all.
const PROGRAMS = ['amberite_app', 'core_cli']
const SEED_LOCK = 'seed.lock'

/**
 * Starts a new build output from another checkout's, so only what differs from it compiles. It
 * takes the one that leaves the fewest crates to compile, preferring those that built the programs.
 * On a ReFS Dev Drive each copy is a block clone that takes no disk space until one side changes.
 * With no source to copy, Cargo compiles everything.
 */
export async function seedBuildOutput(
	worktree: string,
	targetDir: string,
	label: string,
	/** What `rustc -vV` prints here. Another version reuses nothing of what this one compiled. */
	rust?: string,
	stopped: () => boolean = () => false,
): Promise<void> {
	const checkout = NodeFS.realpathSync.native(worktree)
	// Through the same links as `checkout`, which Cargo may report unresolved.
	const relative = (folder: string) =>
		NodePath.relative(checkout, NodeFS.realpathSync.native(folder)).replaceAll('\\', '/')
	// With the crates outside the workspace too, such as rsfx's in its submodule.
	const crates = [...localCrates(worktree, { outside: true }).values()].map((crate) => ({
		folder: relative(crate.folder),
		name: crate.name,
		uses: [...crate.dependencies, ...crate.devDependencies].map(relative),
	}))
	// Unknown when the manifests do not read, so nothing could say what is unchanged.
	if (crates.length === 0) return
	const debug = NodePath.join(targetDir, 'debug')
	const unlock = await lockSeeding(targetDir, debug, label, stopped)
	if (!unlock) return
	try {
		const inputs = [
			'Cargo.toml',
			'Cargo.lock',
			'rust-toolchain.toml',
			'clippy.toml',
			'.cargo',
			...crates.map((crate) => crate.folder),
		]
		const started = Date.now()
		const ours = await checkoutState(worktree, inputs)
		// How many crates a source leaves to compile: those with files that differ or that it wrote
		// after its last Cargo run, and every crate using them. A difference outside every crate,
		// such as in the lockfile, may make all of them compile. Then fewer changed crates win, then
		// fewer differing files.
		const ranking = (from: string, at: number, theirs: ReadonlyMap<string, string | undefined>) => {
			const changed = new Set<string>()
			let differing = 0
			let everything = false
			for (const [path, content] of ours) {
				try {
					const same = content !== undefined && theirs.get(path) === content
					const there = same && NodeFS.statSync(NodePath.join(from, path))
					// A folder's time changes with any file made in it, tracked or not.
					if (there && (!there.isFile() || there.mtimeMs <= at)) continue
				} catch {
					// Removed there meanwhile.
				}
				differing++
				// It changes what clippy reports, never what compiles.
				if (path === 'clippy.toml') continue
				const crate = crates
					.filter((crate) => path === crate.folder || path.startsWith(`${crate.folder}/`))
					.sort((left, right) => right.folder.length - left.folder.length)[0]
				if (crate) changed.add(crate.folder)
				else everything = true
			}
			for (const folder of changed) {
				for (const crate of crates) if (crate.uses.includes(folder)) changed.add(crate.folder)
			}
			return {
				changed: changed.size,
				compiles: everything ? crates.length : changed.size,
				differing,
			}
		}
		const candidates = git(['worktree', 'list', '--porcelain'], worktree)
			.split(/\r?\n/)
			.filter((line) => line.startsWith('worktree '))
			.map((line) => NodePath.join(line.slice('worktree '.length), 'target', 'dev'))
			.filter((source) => !samePath(source, targetDir))
			.filter((source) => NodeFS.existsSync(NodePath.join(source, 'debug')))
			.filter((source) => !builtByOtherRust(source, rust))
		const ranked = await Promise.all(
			candidates.map(async (source) => {
				try {
					const at = NodeFS.statSync(NodePath.join(source, CARGO_STARTED)).mtimeMs
					const from = NodePath.resolve(source, '..', '..')
					const rank = ranking(from, at, await checkoutState(from, inputs))
					return [
						{
							source,
							at,
							built: builtPrograms(source),
							busy: cargoRunning(source),
							from,
							...rank,
						},
					]
				} catch {
					// Never ran Cargo, or removed meanwhile.
					return []
				}
			}),
		)
		const sources = ranked
			.flat()
			.sort(
				(left, right) =>
					Number(right.built) - Number(left.built) ||
					left.compiles - right.compiles ||
					left.changed - right.changed ||
					left.differing - right.differing ||
					Number(left.busy) - Number(right.busy) ||
					right.at - left.at,
			)
		const waiting = Date.now()
		for (const [index, { built, changed, compiles, from, source }] of sources.entries()) {
			const next = sources.slice(index + 1).find(({ busy }) => !busy)
			// Without the programs, the next one lacks third-party crates too.
			const more =
				next?.built === built ? next.compiles - compiles || next.changed - changed : crates.length
			const until = waiting + (next ? more * CLOSER_WAIT_MS_PER_CRATE : ONLY_WAIT_MS)
			await cargoFinished(source, label, () => stopped() || Date.now() > until)
			if (stopped()) return
			// Placed by a runner that took over a killed one's lock.
			if (NodeFS.existsSync(debug)) return
			const seeding = NodePath.join(targetDir, `seeding.${process.pid}.${NodeCrypto.randomUUID()}`)
			const before = idleRun(source)
			if (!before) continue
			if (!NodeFS.existsSync(NodePath.join(source, 'debug', '.fingerprint'))) {
				log('info', `${label} did not copy ${source}, which has no debug/.fingerprint`)
				continue
			}
			const copied = performance.now()
			try {
				// The copy ends before the folder is removed below, whatever happens to the listing.
				const copying = copyBuildOutput(source, seeding)
				const theirs = await checkoutState(from, inputs).finally(() => copying)
				if (idleRun(source) !== before) {
					log('info', `${label} dropped a copy of ${source}, which ran Cargo meanwhile`)
					continue
				}
				const folders = new Map(crates.map(({ folder, name }) => [name, folder]))
				const read = movePaths(seeding, from, worktree, debug, new Set(folders.keys()))
				// Files crates read outside every crate, such as the App's models, need times too.
				const outside = [...read].filter((path) => !ours.has(path) || !theirs.has(path))
				if (outside.length > 0) {
					const [here, there] = await Promise.all([
						checkoutState(worktree, outside),
						checkoutState(from, outside),
					])
					for (const path of outside) {
						ours.set(path, here.get(path))
						theirs.set(path, there.get(path))
					}
				}
				// Before the output is in place, so no Cargo run here sees it with the times unset.
				if (NodeFS.existsSync(debug)) return
				const watched = [...watchedFiles(seeding, worktree, folders)].filter(
					(path) => !ours.has(path),
				)
				const kept =
					setSourceTimes(worktree, from, ours, theirs, started) +
					setWatchedTimes(worktree, from, watched, started)
				// rsfx's cache first: a runner waiting on this one starts Cargo once `debug` is there.
				const cache = NodePath.join(targetDir, 'rsfx')
				NodeFS.rmSync(cache, { force: true, recursive: true })
				if (NodeFS.existsSync(NodePath.join(seeding, 'rsfx'))) {
					NodeFS.renameSync(NodePath.join(seeding, 'rsfx'), cache)
				}
				for (const entry of NodeFS.readdirSync(seeding)) {
					const wrapper = NodePath.join(targetDir, entry)
					// One already here may be running, which Windows does not replace.
					if (entry.startsWith(WRAPPER) && !NodeFS.existsSync(wrapper)) {
						NodeFS.renameSync(NodePath.join(seeding, entry), wrapper)
					}
				}
				NodeFS.renameSync(NodePath.join(seeding, 'debug'), debug)
				log(
					'info',
					`${label} started its build output from ${source} in ${Math.round((performance.now() - copied) / 1000)}s, ${kept} of ${ours.size + watched.length} input files unchanged`,
				)
				return
			} catch (error) {
				log('warning', `${label} could not copy ${source}: ${String(error)}`)
			} finally {
				try {
					NodeFS.rmSync(seeding, { force: true, recursive: true })
				} catch {
					// Held open for a moment, as Windows does: `cargoRunning` removes it later.
				}
			}
		}
	} catch (error) {
		log('warning', `${label} could not start its build output from another: ${String(error)}`)
	} finally {
		// Started empty when nothing was copied, so a runner waiting here compiles into it too,
		// rather than copying under this one's Cargo run. A stopped one compiles nothing, so the next
		// run still copies.
		if (!stopped()) NodeFS.mkdirSync(debug, { recursive: true })
		unlock()
	}
}

/**
 * Lets one runner at a time start this build output. The others wait for it, then find it
 * started. `undefined` when another runner started it, or this one stopped.
 */
async function lockSeeding(
	targetDir: string,
	debug: string,
	label: string,
	stopped: () => boolean,
): Promise<(() => void) | undefined> {
	NodeFS.mkdirSync(targetDir, { recursive: true })
	const lock = NodePath.join(targetDir, SEED_LOCK)
	const holder = () => {
		try {
			return NodeFS.readFileSync(lock, 'utf8')
		} catch {
			return undefined
		}
	}
	const age = () => {
		try {
			return Date.now() - NodeFS.statSync(lock).mtimeMs
		} catch {
			return 0
		}
	}
	const mine = String(process.pid)
	let told = false
	for (;;) {
		if (stopped() || NodeFS.existsSync(debug)) return undefined
		try {
			NodeFS.writeFileSync(lock, mine, { flag: 'wx' })
			return () => {
				try {
					if (holder() === mine) NodeFS.rmSync(lock, { force: true })
				} catch {
					// Held open for a moment, as Windows does. The output exists, so no one waits on it.
				}
			}
		} catch (error) {
			if (!isRecord(error) || error.code !== 'EEXIST') throw error
		}
		const seen = holder()
		// A runner killed while seeding leaves its lock, empty if killed as it wrote it. Read again
		// before removing it: another waiter may already have taken it over.
		const dead = seen ? !processIsRunning(Number(seen)) : seen === '' && age() > 5000
		if (dead) {
			try {
				if (holder() === seen) NodeFS.rmSync(lock, { force: true })
			} catch {
				// Held open for a moment, as Windows does.
			}
			continue
		}
		if (seen && !told) {
			log('info', `${label} waits for runner ${seen}, which is starting ${debug}`)
			told = true
		}
		await new Promise((resolve) => setTimeout(resolve, 500))
	}
}

/**
 * Moves away a build output another Rust version compiled, so this checkout starts again from a
 * copy of one ours compiled, where Cargo would compile every crate.
 */
export function dropOtherRust(targetDir: string, label: string, rust: string | undefined): void {
	const debug = NodePath.join(targetDir, 'debug')
	if (!NodeFS.existsSync(debug) || !builtByOtherRust(targetDir, rust)) return
	if (cargoRunning(targetDir)) return
	// Named as a copy in progress is, so `cargoRunning` removes it if this runner is killed.
	const old = NodePath.join(targetDir, `seeding.${process.pid}.${NodeCrypto.randomUUID()}`)
	try {
		NodeFS.renameSync(debug, old)
	} catch {
		log(
			'warning',
			`${label} compiles every crate again: another Rust version compiled ${debug}, and a program holds it open`,
		)
		return
	}
	// So a checkout copying it at this moment drops the copy.
	NodeFS.rmSync(NodePath.join(targetDir, CARGO_STARTED), { force: true })
	log('info', `${label} starts its build output again: another Rust version compiled the last one`)
	// Takes a while, so beside the build.
	void NodeFS.promises.rm(old, { force: true, recursive: true }).catch(() => undefined)
}

/** What `CARGO_STARTED` holds: an ID of the Cargo run, and what `rustc -vV` prints there. */
export function cargoStart(rust = ''): string {
	return `${NodeCrypto.randomUUID()}\n${rust}`
}

/** Whether Cargo last ran there with another Rust version, or one it did not record. */
function builtByOtherRust(targetDir: string, rust: string | undefined): boolean {
	if (rust === undefined) return false
	try {
		const run = NodeFS.readFileSync(NodePath.join(targetDir, CARGO_STARTED), 'utf8')
		return run.slice(run.indexOf('\n') + 1) !== rust
	} catch {
		// Copied, and Cargo has not run yet.
		return false
	}
}

/** Waits until no Cargo runs in a build output, or `gaveUp`. */
async function cargoFinished(
	targetDir: string,
	label: string,
	gaveUp: () => boolean,
): Promise<void> {
	let told = false
	while (!gaveUp() && NodeFS.existsSync(targetDir) && cargoRunning(targetDir)) {
		if (!told) log('info', `${label} waits for Cargo in ${targetDir}, the closest build to copy`)
		told = true
		await new Promise((resolve) => setTimeout(resolve, 500))
	}
}

/** Whether both programs were compiled there, or where it was copied from. */
function builtPrograms(targetDir: string): boolean {
	const deps = NodePath.join(targetDir, 'debug', 'deps')
	const files = NodeFS.existsSync(deps) ? NodeFS.readdirSync(deps) : []
	// Only Windows leaves out the hash. With one, it is a program's tests there.
	const hash = process.platform === 'win32' ? '' : '-[0-9a-f]{16}'
	return PROGRAMS.every((program) => {
		const name = new RegExp(`^${programFile(`${program}${hash}`)}$`)
		return files.some((file) => name.test(file))
	})
}

/** The latest Cargo run in a build output, while none runs there. */
function idleRun(targetDir: string): string | undefined {
	try {
		// Read before the markers, the reverse of the order `runCargo` writes them.
		const run = NodeFS.readFileSync(NodePath.join(targetDir, CARGO_STARTED), 'utf8')
		return cargoRunning(targetDir) ? undefined : run
	} catch {
		return undefined
	}
}

/**
 * Whether a Cargo run is in progress in a build output, by its runner's or Cargo's process. Removes
 * what killed runners left: their markers, which a reused process ID would keep alive, and copies.
 */
export function cargoRunning(targetDir: string): boolean {
	let running = false
	for (const entry of NodeFS.readdirSync(targetDir)) {
		const [name, pid] = entry.split('.')
		if (name !== CARGO_RUNNING && name !== 'seeding') continue
		const file = NodePath.join(targetDir, entry)
		const pids = [Number(pid)]
		try {
			if (name === CARGO_RUNNING) pids.push(Number(NodeFS.readFileSync(file, 'utf8')))
		} catch {
			// Removed this instant.
		}
		if (pids.some((alive) => alive > 0 && processIsRunning(alive))) {
			running ||= name === CARGO_RUNNING
			continue
		}
		try {
			NodeFS.rmSync(file, { force: true, recursive: true })
		} catch {
			// Held open for a moment, as Windows does: a later run removes it.
		}
	}
	return running
}

/**
 * Copies the seeded folders of `from` (a checkout's `target/dev`) and the compiled
 * `rustc-wrapper.rs`, leaving out files Cargo is writing or removing.
 */
async function copyBuildOutput(from: string, to: string): Promise<void> {
	NodeFS.mkdirSync(to, { recursive: true })
	const copies = NodeFS.readdirSync(from)
		.filter((entry) => entry.startsWith(WRAPPER))
		.map((entry) => [NodePath.join(from, entry), NodePath.join(to, entry)] as const)
	for (const folder of SEEDED_FOLDERS) {
		const source = NodePath.join(from, folder)
		if (!NodeFS.existsSync(source)) continue
		const target = NodePath.join(to, folder)
		NodeFS.mkdirSync(target, { recursive: true })
		for (const entry of NodeFS.readdirSync(source)) {
			copies.push([NodePath.join(source, entry), NodePath.join(target, entry)])
		}
	}
	for (const { folder, session } of newestSessions(NodePath.join(from, INCREMENTAL))) {
		const target = NodePath.join(to, INCREMENTAL, folder)
		NodeFS.mkdirSync(target, { recursive: true })
		copies.push([NodePath.join(from, INCREMENTAL, folder, session), NodePath.join(target, session)])
		// rustc removes a session that has no lock file, named by all but its last part.
		NodeFS.writeFileSync(NodePath.join(target, `${session.replace(/-[^-]+$/, '')}.lock`), '')
	}
	await copyFiles(copies)
}

/**
 * The last compile rustc finished in each folder of its incremental data (`<crate>-<hash>`), for
 * the `INCREMENTAL_KINDS` newest folders of each crate.
 */
function newestSessions(
	incremental: string,
): ReadonlyArray<{ readonly folder: string; readonly session: string }> {
	if (!NodeFS.existsSync(incremental)) return []
	const taken = new Map<string, number>()
	return (
		NodeFS.readdirSync(incremental)
			.flatMap((folder) => {
				const session = NodeFS.readdirSync(NodePath.join(incremental, folder))
					.filter((name) => /^s-\w+-\w+-(?!working$)\w+$/.test(name))
					.sort()
					.at(-1)
				return session ? [{ folder, session }] : []
			})
			// A session's name starts with when it was, in base 36.
			.sort((left, right) => (left.session < right.session ? 1 : -1))
			.filter(({ folder }) => {
				const crate = folder.replace(/-[^-]+$/, '')
				const count = (taken.get(crate) ?? 0) + 1
				taken.set(crate, count)
				return count <= INCREMENTAL_KINDS
			})
	)
}

/**
 * Points what Cargo and build scripts recorded about other checkouts at this one: the App's icons,
 * the folders tauri's permission files are in, files crates read outside their folder, and the
 * paths in rsfx's cache. Older copies may name a checkout since deleted. The times stay, since
 * Cargo compares them. Returns the files crates read here, relative to it.
 */
function movePaths(
	seeding: string,
	from: string,
	to: string,
	debug: string,
	/** The local crates' names. */
	crates: ReadonlySet<string>,
): ReadonlySet<string> {
	const json = (path: string) => JSON.stringify(path).slice(1, -1)
	const exact = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	// Windows paths ignore case, so a shell may have written another drive letter's case.
	const flags = process.platform === 'win32' ? 'gi' : 'g'
	const checkout = new RegExp(`${exact(from)}(?=[\\\\/])`, flags)
	const checkoutInJson = new RegExp(`${exact(json(from))}(?=\\\\\\\\|/)`, flags)
	const outputs =
		process.platform === 'win32'
			? /[A-Za-z]:\\(?:[^\\/\r\n"';:]+\\)*?target\\dev\\debug\\/g
			: /\/(?:[^\\/\s"';:]+\/)*?target\/dev\/debug\//g
	// JSON doubles each `\`.
	const outputsInJson = new RegExp(outputs.source.replaceAll('\\\\', '\\\\\\\\'), 'g')
	const move = (text: string) =>
		text
			.replace(checkout, () => to)
			.replace(checkoutInJson, () => json(to))
			.replace(outputs, () => `${debug}${NodePath.sep}`)
			.replace(outputsInJson, () => json(`${debug}${NodePath.sep}`))
	const visit = (file: string) => {
		const { atime, mtime, size } = NodeFS.statSync(file)
		if (size > 1024 * 1024) return
		const text = NodeFS.readFileSync(file, 'utf8')
		if (text.includes('\0')) return
		const moved = move(text)
		if (moved === text) return
		NodeFS.writeFileSync(file, moved)
		NodeFS.utimesSync(file, atime, mtime)
	}
	const walk = (folder: string) => {
		for (const entry of NodeFS.readdirSync(folder, { withFileTypes: true })) {
			const path = NodePath.join(folder, entry.name)
			if (entry.isDirectory()) walk(path)
			else if (entry.isFile()) visit(path)
		}
	}
	const build = NodePath.join(seeding, 'debug', 'build')
	for (const unit of NodeFS.existsSync(build) ? NodeFS.readdirSync(build) : []) {
		for (const name of ['output', 'root-output']) {
			const file = NodePath.join(build, unit, name)
			if (NodeFS.existsSync(file)) visit(file)
		}
		const out = NodePath.join(build, unit, 'out')
		if (NodeFS.existsSync(out)) walk(out)
	}
	if (NodeFS.existsSync(NodePath.join(seeding, 'rsfx'))) walk(NodePath.join(seeding, 'rsfx'))
	const read = new Set<string>()
	const fingerprints = NodePath.join(seeding, 'debug', '.fingerprint')
	for (const unit of NodeFS.existsSync(fingerprints) ? NodeFS.readdirSync(fingerprints) : []) {
		if (!crates.has(unit.replace(/-[0-9a-f]{16}$/, ''))) continue
		for (const name of NodeFS.readdirSync(NodePath.join(fingerprints, unit))) {
			if (name.startsWith('dep-')) moveDepInfo(NodePath.join(fingerprints, unit, name), to, read)
		}
	}
	return read
}

/**
 * Points the files Cargo recorded a local crate reading outside its folder, such as the
 * workspace's `Cargo.toml`, at this checkout. Each is the longest ending of its path that is a file
 * here. Cargo finds them missing once their checkout is deleted, and compiles the crate again.
 */
function moveDepInfo(file: string, to: string, read: Set<string>): void {
	const bytes = NodeFS.readFileSync(file)
	// Cargo's format: a version, the files (a kind, a path and maybe a checksum), then environment
	// variables. Any other version is left alone, and compiles again at worst.
	if (!bytes.subarray(0, 6).equals(Buffer.from([1, 0, 0, 0, 0xff, 1]))) return
	const here = new Set(NodeFS.readdirSync(to))
	const move = (path: string) => {
		if (!NodePath.isAbsolute(path)) return path
		for (const { index } of path.matchAll(/[\\/]/g)) {
			const rest = path.slice(index + 1)
			const top = rest.split(/[\\/]/)[0]
			if (top && here.has(top) && NodeFS.existsSync(NodePath.join(to, rest))) {
				read.add(NodePath.relative(to, NodePath.join(to, rest)).replaceAll('\\', '/'))
				return `${to}${path[index]}${rest}`
			}
		}
		return path
	}
	const parts: Array<Buffer> = []
	let at = 6
	let copied = 0
	const take = (length: number) => {
		if (at + length > bytes.length) throw new RangeError('Shorter than its lengths say.')
		at += length
		return bytes.subarray(at - length, at)
	}
	const size = () => take(4).readUInt32LE(0)
	try {
		for (let files = size(); files > 0; files--) {
			take(1)
			const start = at
			const path = take(size()).toString('utf8')
			const moved = move(path)
			if (moved !== path) {
				const text = Buffer.from(moved, 'utf8')
				const length = Buffer.alloc(4)
				length.writeUInt32LE(text.length)
				parts.push(bytes.subarray(copied, start), length, text)
				copied = at
			}
			if (take(1)[0]) {
				take(8)
				take(size())
			}
		}
		for (let variables = size(); variables > 0; variables--) {
			take(size())
			if (take(1)[0]) take(size())
		}
	} catch {
		return
	}
	if (at !== bytes.length || parts.length === 0) return
	parts.push(bytes.subarray(copied))
	const { atime, mtime } = NodeFS.statSync(file)
	NodeFS.writeFileSync(file, Buffer.concat(parts))
	NodeFS.utimesSync(file, atime, mtime)
}

/**
 * The files the local crates' build scripts watch, relative to the checkout. Their output names
 * each one from the crate's folder, or in full.
 */
function watchedFiles(
	seeding: string,
	worktree: string,
	/** Each local crate's folder, relative to the checkout, by name. */
	folders: ReadonlyMap<string, string>,
): ReadonlySet<string> {
	const watched = new Set<string>()
	const build = NodePath.join(seeding, 'debug', 'build')
	for (const unit of NodeFS.existsSync(build) ? NodeFS.readdirSync(build) : []) {
		const folder = folders.get(unit.replace(/-[0-9a-f]{16}$/, ''))
		const output = NodePath.join(build, unit, 'output')
		if (folder === undefined || !NodeFS.existsSync(output)) continue
		for (const line of NodeFS.readFileSync(output, 'utf8').split(/\r?\n/)) {
			const path = /^cargo::?rerun-if-changed=(?<path>.+)$/.exec(line)?.groups?.path
			if (!path) continue
			const relative = NodePath.relative(worktree, NodePath.resolve(worktree, folder, path))
			if (!relative.startsWith('..') && !NodePath.isAbsolute(relative)) {
				watched.add(relative.replaceAll('\\', '/'))
			}
		}
	}
	return watched
}

/**
 * Cargo reruns a build script when a file it watches is newer than its last run. Files outside the
 * crates can be untracked, such as what an install wrote, so each one with the same bytes in `from`
 * takes its time there, unless written since `started`, and every other one the time now: an older
 * differing file would let the copied generated code stand. Returns how many kept theirs.
 */
function setWatchedTimes(
	worktree: string,
	from: string,
	paths: ReadonlyArray<string>,
	started: number,
): number {
	const now = new Date()
	let kept = 0
	for (const path of paths) {
		const here = NodePath.join(worktree, path)
		const there = NodePath.join(from, path)
		let stat: NodeFS.Stats
		try {
			stat = NodeFS.statSync(here)
		} catch {
			// Missing here, so the build script runs again.
			continue
		}
		if (!stat.isFile() || stat.mtimeMs > started) continue
		let same = false
		try {
			same = NodeFS.readFileSync(here).equals(NodeFS.readFileSync(there))
		} catch {
			// Missing in `from`: it differs.
		}
		if (same) {
			const { atime, mtime } = NodeFS.statSync(there)
			NodeFS.utimesSync(here, atime, mtime)
			kept++
		} else {
			NodeFS.utimesSync(here, now, now)
		}
	}
	return kept
}

/**
 * Cargo compiles a crate when a file it read is newer than its build, and the copied output keeps
 * its times in `from`. So each Rust file and folder the same in `from` gets its time there, and
 * every other one, or one written since `started`, the time now. Returns how many kept theirs.
 */
function setSourceTimes(
	worktree: string,
	from: string,
	ours: ReadonlyMap<string, string | undefined>,
	theirs: ReadonlyMap<string, string | undefined>,
	started: number,
): number {
	const now = new Date()
	let kept = 0
	for (const [path, content] of ours) {
		const file = NodePath.join(worktree, path)
		try {
			const edited = NodeFS.statSync(file).mtimeMs > started
			if (!edited && content !== undefined && theirs.get(path) === content) {
				const { atime, mtime } = NodeFS.statSync(NodePath.join(from, path))
				NodeFS.utimesSync(file, atime, mtime)
				kept++
			} else {
				NodeFS.utimesSync(file, now, now)
			}
		} catch {
			// Removed meanwhile, here or in `from`. Cargo finds it missing or new.
			try {
				NodeFS.utimesSync(file, now, now)
			} catch {
				// Removed here.
			}
		}
	}
	return kept
}

/**
 * The files and folders under `paths` in a checkout, submodules' included, each by what Cargo would
 * see change: a file's blob, a folder's entries. Files edited, new or removed are there with no
 * content, so they never count as unchanged.
 */
async function checkoutState(
	checkout: string,
	paths: ReadonlyArray<string>,
): Promise<Map<string, string | undefined>> {
	const state = new Map<string, string | undefined>()
	const folders = new Map<string, Set<string>>()
	const list = (path: string) => {
		for (let child = path; child.includes('/'); child = NodePath.posix.dirname(child)) {
			const folder = NodePath.posix.dirname(child)
			folders.set(folder, (folders.get(folder) ?? new Set()).add(NodePath.posix.basename(child)))
		}
	}
	/** The files under `within` in the repository at `root`, a folder of the checkout or `.`. */
	const read = async (root: string, within: ReadonlyArray<string>) => {
		if (within.length === 0) return
		const cwd = NodePath.join(checkout, root)
		const named = (path: string) => NodePath.posix.join(root, path)
		const [changed, tracked] = await Promise.all([
			gitBeside(['ls-files', '-m', '-o', '-d', '--exclude-standard', '-z', '--', ...within], cwd),
			gitBeside(['ls-files', '-s', '-z', '--', ...within], cwd),
		])
		const edited = new Set(changed.split('\0').filter(Boolean))
		for (const entry of tracked.split('\0')) {
			const fields = /^(?<mode>\d+) (?<blob>\w+) \d+\t(?<path>.+)$/s.exec(entry)?.groups
			// Symlinks and submodules have no time of their own.
			if (!fields?.blob || !fields.path || fields.mode === '120000' || fields.mode === '160000') {
				continue
			}
			if (!edited.has(fields.path)) {
				list(named(fields.path))
				state.set(named(fields.path), fields.blob)
			}
		}
		for (const path of edited) {
			if (!NodeFS.existsSync(NodePath.join(cwd, path))) continue
			list(named(path))
			state.set(named(path), undefined)
		}
	}
	// Git in the checkout refuses paths inside a submodule, so its own Git lists them.
	const nested = submodules(checkout).filter((submodule) =>
		NodeFS.existsSync(NodePath.join(checkout, submodule, '.git')),
	)
	const inside = (submodule: string, path: string) =>
		path === submodule || path.startsWith(`${submodule}/`)
	await Promise.all([
		read(
			'.',
			paths.filter((path) => !nested.some((submodule) => inside(submodule, path))),
		),
		...nested.map((submodule) =>
			read(
				submodule,
				paths
					.filter((path) => inside(submodule, path))
					.map((path) => NodePath.posix.relative(submodule, path) || '.'),
			),
		),
	])
	for (const [folder, names] of folders) state.set(folder, [...names].sort().join('\0'))
	return state
}
