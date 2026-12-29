import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeWorkerThreads from 'node:worker_threads'

// Node copies four files at a time however many are asked for, and each copy mostly waits.
const COPIERS = 16

/** A file or folder to copy, and where to. The folder it goes in is there. */
export type Copy = readonly [from: string, to: string]

/**
 * Copies files and whole folders, many at a time, keeping their times. It leaves out the compiler's
 * scratch files, and files removed meanwhile.
 */
export async function copyFiles(copies: ReadonlyArray<Copy>): Promise<void> {
	const next = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)
	const copiers = Array.from(
		{ length: Math.min(COPIERS, copies.length) },
		() =>
			new Promise<void>((resolve, reject) => {
				const copier = new NodeWorkerThreads.Worker(new URL(import.meta.url), {
					workerData: { copies, next } satisfies CopierData,
				})
				copier.once('error', reject)
				copier.once('exit', () => resolve())
			}),
	)
	// Every copier stops before the caller removes the folder.
	const failed = (await Promise.allSettled(copiers)).find((copier) => copier.status === 'rejected')
	if (failed) throw failed.reason
}

type CopierData = { readonly copies: ReadonlyArray<Copy>; readonly next: SharedArrayBuffer }

/** Takes the next copy no other copier took, until none is left or one failed. */
function runCopier({ copies, next }: CopierData): void {
	const taken = new Int32Array(next)
	try {
		for (;;) {
			const copy = copies[Atomics.add(taken, 0, 1)]
			if (!copy) return
			copyEntry(...copy)
		}
	} catch (error) {
		Atomics.store(taken, 0, copies.length)
		throw error
	}
}

function copyEntry(from: string, to: string): void {
	const name = NodePath.basename(from)
	if (name.startsWith('.tmp') || name.startsWith('rmeta')) return
	try {
		const stat = NodeFS.lstatSync(from)
		if (stat.isDirectory()) {
			NodeFS.mkdirSync(to, { recursive: true })
			for (const entry of NodeFS.readdirSync(from)) {
				copyEntry(NodePath.join(from, entry), NodePath.join(to, entry))
			}
		} else if (stat.isFile()) {
			NodeFS.copyFileSync(from, to, NodeFS.constants.COPYFILE_FICLONE)
			// Windows keeps the file's times, which Cargo compares.
			if (process.platform !== 'win32') NodeFS.utimesSync(to, stat.atime, stat.mtime)
		}
	} catch (error) {
		if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
	}
}

const data: unknown = NodeWorkerThreads.workerData
if (!NodeWorkerThreads.isMainThread && isCopierData(data)) runCopier(data)

/** Whether this thread is a copier, and not a program's or a test runner's own thread. */
function isCopierData(value: unknown): value is CopierData {
	return (
		typeof value === 'object' &&
		value !== null &&
		'copies' in value &&
		'next' in value &&
		value.next instanceof SharedArrayBuffer
	)
}
