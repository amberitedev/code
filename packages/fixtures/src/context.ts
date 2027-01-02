// What a fixture's helpers share while it runs: the dev runner it talks to, and what `stack` made.
import * as Schema from 'effect/Schema'

/** The part of the dev runner's status a fixture reads. */
export interface Runtime {
	readonly programs: Readonly<Record<string, string>>
	readonly stackId?: string
	readonly hideWindows: boolean
	readonly apps: ReadonlyArray<{
		readonly dataDir: string
		readonly index: number
		readonly name: string
		readonly tabUrl?: string
	}>
	readonly cores: ReadonlyArray<{
		readonly dataDir: string
		readonly index: number
		readonly url: string
	}>
	readonly urls: { readonly backend: string }
}

/** How the fixture command lets a fixture reach the running dev stack. */
export interface Runner {
	readonly worktree: string
	readonly primary: string
	readonly data: string
	/** The status the runner pushed last. Throws once the runner can no longer be used. */
	readonly runtime: () => Runtime
	/** Stops everything that holds data. Resolves once it has stopped. */
	readonly halt: () => Promise<void>
	/** Starts the stack file the fixture just wrote. */
	readonly startStack: () => Promise<void>
	/** Starts a program again. Resolves once it answers or has failed, with its state. */
	readonly restart: (label: string) => Promise<string>
	/** Stops a program on purpose. Resolves once it has exited, with its state. */
	readonly stop: (label: string) => Promise<string>
}

export interface Account {
	readonly kind: 'account'
	readonly name: string
	readonly id: string
}

export interface App {
	readonly kind: 'app'
	readonly name: string
	/** Its place in the stack, from 1. The runner calls it `app:<index>`. */
	readonly index: number
	/** Its data folder: databases, `profiles/` with one folder per instance, and the rest. */
	readonly dir: string
	readonly account: Account
}

export interface Core {
	readonly kind: 'core'
	/** Its place in the stack, from 1. The runner calls it `core:<index>`. */
	readonly index: number
	/** Its data folder: `db/`, `servers/` with one folder per server, and the rest. */
	readonly dir: string
	readonly id: string
	/** `null` while nobody has paired it. */
	readonly owner: Account | null
}

/** What a fixture or its kit rejects with. Most are thrown from plain code. */
export class FixtureError extends Schema.TaggedError<FixtureError>()('FixtureError', {
	message: Schema.String,
}) {}

let runner: Runner | undefined

export function begin(value: Runner): void {
	runner = value
	state.stack = undefined
	state.dirty.clear()
	state.backendSessions.clear()
	state.coreTokens.clear()
}

export function current(): Runner {
	if (!runner) {
		throw new FixtureError({
			message:
				'Fixture helpers only work in a file the fixture command runs: vp run fixture <file>',
		})
	}
	return runner
}

export const state = {
	stack: undefined as
		| { readonly apps: ReadonlyArray<App>; readonly cores: ReadonlyArray<Core> }
		| undefined,
	/** Programs whose rows were written while they ran, by runner label. */
	dirty: new Set<string>(),
	/** Backend sessions by account name. */
	backendSessions: new Map<string, { readonly session: string; readonly userId: string }>(),
	/** Core sessions by `<core index>:<account name>`. */
	coreTokens: new Map<string, string>(),
}

/** The runner's status, which it pushes as it changes. */
export function runtime(): Runtime {
	return current().runtime()
}

/** Runs one named part of a fixture and prints how long it took, so a slow apply shows where. */
export async function step<T>(name: string, work: () => Promise<T>): Promise<T> {
	const started = performance.now()
	const result = await work()
	console.log(`[fixture]   ${name} · ${((performance.now() - started) / 1000).toFixed(1)} s`)
	return result
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Asks `check` until it returns something, and returns that. For a helper to wait on work a
 * program finishes in the background, so the fixture's next line finds it done.
 */
export async function until<T>(
	what: string,
	check: () => Promise<T | undefined | null | false> | T | undefined | null | false,
	options: { readonly timeoutMs?: number; readonly everyMs?: number } = {},
): Promise<T> {
	const deadline = Date.now() + (options.timeoutMs ?? 120_000)
	for (;;) {
		const value = await check()
		if (value !== undefined && value !== null && value !== false) return value
		if (Date.now() > deadline) throw new FixtureError({ message: `Gave up waiting until ${what}.` })
		await sleep(options.everyMs ?? 100)
	}
}
