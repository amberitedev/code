// `stack`: a fixture's first line. It replaces the dev stack's data and starts exactly the Apps
// and Cores it names, each made ready the way a person would: the App signs in, the Core is paired
// with the code it shows.

import * as NodeChildProcess from 'node:child_process'
import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeSqlite from 'node:sqlite'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Stream from 'effect/Stream'

import {
	SCHEMA_STAMP,
	schemaStamp,
	writeLocalWranglerConfig,
} from '../../../scripts/wrangler-config.ts'
import { backendSession, rpc } from './backend.ts'
import { answers } from './call.ts'
import { onCore } from './engine.ts'
import {
	type Account,
	type App,
	type Core,
	current,
	FixtureError,
	runtime,
	state,
	step,
	until,
} from './context.ts'
import { fillGameFiles, forgetMergedProfiles } from './downloads.ts'
import { desktop } from './engine.ts'
import { patch, sql } from './rows.ts'

/** A first Rust build of the App and the Core fits in this. */
const START_MS = 9 * 60_000
/** What an apply leaves in a program's folder: its game files and the App window's browser profile. */
const KEPT = new Set(['meta', 'webview2'])

type Stack<A extends string, U extends string> = { readonly [Name in A]: App } & {
	readonly [Name in U]: Account
} & { readonly cores: ReadonlyArray<Core> }

/**
 * Wipes the dev stack's data and starts this stack on it. `apps` is one App each, signed in to the
 * account of that name; `users` are accounts with no App; `cores` is one Core each, paired to
 * `owner`, or showing its pairing code when `owner` is `null`. Returns them by name or in order.
 */
export async function stack<const A extends string = never, const U extends string = never>(input: {
	readonly apps?: ReadonlyArray<A>
	readonly users?: ReadonlyArray<U>
	readonly cores?: ReadonlyArray<{ readonly owner: NoInfer<A | U> | null }>
}): Promise<Stack<A, U>> {
	const runner = current()
	if (state.stack)
		throw new FixtureError({ message: 'A fixture declares its stack once, on its first line.' })
	const apps: ReadonlyArray<string> = input.apps ?? []
	const users: ReadonlyArray<string> = input.users ?? []
	const cores = input.cores ?? []
	const names = [...apps, ...users]
	for (const name of names) {
		if (!/^[a-z][a-z0-9_]{1,30}$/.test(name) || name === 'cores') {
			throw new FixtureError({
				message: `"${name}" cannot name an account: use lowercase letters, digits and _.`,
			})
		}
	}
	if (new Set(names).size !== names.length)
		throw new FixtureError({ message: 'Two accounts share a name.' })

	const appDir = (index: number) => NodePath.join(runner.data, 'apps', String(index))
	const coreDir = (index: number) => NodePath.join(runner.data, 'cores', String(index))
	const loginDir = NodePath.join(runner.primary, '.data', 'my-login')
	let login: Login | undefined
	await step('stop the stack and clear its data', async () => {
		await runner.halt()
		keepLogin(appDir(1), loginDir)
		clearData(runner.data)
		if (apps.length > 0 && !runtime().hideWindows && NodeFS.existsSync(loginDir)) {
			login = JSON.parse(NodeFS.readFileSync(NodePath.join(loginDir, 'account.json'), 'utf8'))
			NodeFS.cpSync(NodePath.join(loginDir, KEY_FILE), NodePath.join(appDir(1), KEY_FILE))
		}
		const storage = NodePath.join(runner.data, 'backend', 'v3')
		NodeFS.cpSync(emptyBackend(runner.worktree, runner.primary), storage, { recursive: true })
		// The next start then knows it has every migration.
		NodeFS.writeFileSync(
			NodePath.join(storage, SCHEMA_STAMP),
			schemaStamp(NodePath.join(runner.worktree, 'apps', 'backend')),
		)
	})

	// The developer keeps the fixture's name for them in code, and has their own everywhere else.
	const username = (name: string) => (login && name === apps[0] ? login.username : name)
	const id = NodeCrypto.randomUUID()
	NodeFS.writeFileSync(
		NodePath.join(runner.data, 'stack.json'),
		`${JSON.stringify({ apps: apps.map((name) => ({ name: username(name) })), cores: cores.length, id }, null, '\t')}\n`,
	)
	await step('start the backend and copy the game files', async () => {
		await runner.startStack()
		// Beside the start, since a new checkout has thousands of them. The programs read them only
		// once asked to install something.
		for (const index of apps.keys()) await fillGameFiles(runner.primary, 'app', appDir(index + 1))
		for (const index of cores.keys())
			await fillGameFiles(runner.primary, 'core', coreDir(index + 1))
		// The status this checkout reads arrives beside the answer, so wait to see the new stack.
		await until('the dev runner starts the stack', () => runtime().stackId === id, {
			timeoutMs: 60_000,
		})
		await until('the backend answers', () => answers('backend'), { timeoutMs: START_MS })
	})

	// An App creates its own account as it signs in, so those accounts are read only afterwards.
	if (apps.length > 0) {
		await step(`start and sign in ${apps.join(', ')}`, () =>
			Promise.all(apps.map((name, index) => appSignedIn(name, index + 1))),
		)
	}
	const accounts = new Map<string, Account>()
	for (const name of names) {
		const { userId } = await backendSession(username(name))
		accounts.set(name, { kind: 'account', name: username(name), id: userId })
	}
	const made: Record<string, App | Account | ReadonlyArray<Core>> = {}
	const madeApps = apps.map((name, index): App => {
		return {
			kind: 'app',
			name,
			index: index + 1,
			dir: appDir(index + 1),
			account: accounts.get(name)!,
		}
	})
	for (const app of madeApps) made[app.name] = app
	if (login) await useLogin(madeApps[0]!, login)
	for (const name of users) made[name] = accounts.get(name)!
	const madeCores =
		cores.length === 0
			? []
			: await step(
					`start and pair ${cores.length === 1 ? 'the Core' : `${cores.length} Cores`}`,
					() =>
						Promise.all(
							cores.map(({ owner }, index) =>
								pair(index + 1, coreDir(index + 1), owner === null ? null : accounts.get(owner)!),
							),
						),
				)
	made.cores = madeCores
	state.stack = { apps: madeApps, cores: madeCores }
	return made as Stack<A, U>
}

/** The developer's row of `minecraft_users`, its tokens encrypted with the App's key beside it. */
interface Login {
	readonly uuid: string
	readonly username: string
	readonly access_token: string
	readonly refresh_token: string
	readonly expires: number
}
const KEY_FILE = 'sign-in.key'

/** Saves the real Minecraft account an App is signed in to, for the stacks of every checkout. */
function keepLogin(appDir: string, loginDir: string): void {
	const row = firstValue(
		NodePath.join(appDir, 'app.db'),
		`SELECT json_object('uuid', uuid, 'username', username, 'access_token', access_token,
			'refresh_token', refresh_token, 'expires', expires)
		FROM minecraft_users WHERE active = 1 AND access_token NOT LIKE 'dev:%'`,
	)
	if (!row) return
	NodeFS.cpSync(NodePath.join(appDir, KEY_FILE), NodePath.join(loginDir, KEY_FILE))
	NodeFS.writeFileSync(NodePath.join(loginDir, 'account.json'), row)
}

/** Makes the account's made-up Minecraft account the real one, on the backend and in its App. */
async function useLogin(app: App, login: Login): Promise<void> {
	const { uuid, username, access_token, refresh_token, expires } = login
	await patch('backend', 'users', { id: app.account.id }, { main_minecraft: uuid })
	await patch('backend', 'minecraft_accounts', { user_id: app.account.id }, { id: uuid })
	await sql(
		app,
		`INSERT INTO minecraft_users (uuid, active, username, access_token, refresh_token, expires)
		VALUES (?, 1, ?, ?, ?, ?)`,
		[uuid, username, access_token, refresh_token, expires],
	)
}

/** Empties the backend's storage and every App's and Core's folder, down to what is kept. */
function clearData(data: string): void {
	// Data from before fixtures (`scenarios/`, `core/`) pairs with this backend database: keep it.
	const legacy = NodePath.join(data, 'backend', 'v3-before-fixtures')
	const storage = NodePath.join(data, 'backend', 'v3')
	const firstApply = !NodeFS.existsSync(NodePath.join(data, 'stack.json'))
	if (
		firstApply &&
		NodeFS.existsSync(NodePath.join(data, 'scenarios')) &&
		NodeFS.existsSync(storage) &&
		!NodeFS.existsSync(legacy)
	) {
		NodeFS.renameSync(storage, legacy)
	}
	// A program that just stopped can hold its files for a moment longer.
	const remove = (path: string) =>
		NodeFS.rmSync(path, { recursive: true, force: true, maxRetries: 40, retryDelay: 150 })
	remove(storage)
	for (const kind of ['apps', 'cores']) {
		const root = NodePath.join(data, kind)
		if (!NodeFS.existsSync(root)) continue
		for (const program of NodeFS.readdirSync(root)) {
			for (const entry of NodeFS.readdirSync(NodePath.join(root, program))) {
				if (!KEPT.has(entry)) remove(NodePath.join(root, program, entry))
			}
			forgetMergedProfiles(NodePath.join(root, program))
		}
	}
}

/**
 * The backend's storage with every migration applied and no rows, made by its own migration tool
 * once per schema and shared by every checkout.
 */
function emptyBackend(worktree: string, primary: string): string {
	const backend = NodePath.join(worktree, 'apps', 'backend')
	const made = NodePath.join(
		primary,
		'target',
		'dev-shared',
		'fixtures',
		`backend-${schemaStamp(backend).slice(0, 16)}`,
	)
	if (!NodeFS.existsSync(made)) {
		// Built beside its place and moved in, so a checkout applying at the same time never copies half.
		const partial = `${made}.${process.pid}`
		NodeFS.rmSync(partial, { recursive: true, force: true })
		const result = NodeChildProcess.spawnSync(
			process.execPath,
			[
				NodePath.join(worktree, 'node_modules', 'vite-plus', 'bin', 'vp'),
				...[
					'exec',
					'wrangler',
					'd1',
					'migrations',
					'apply',
					'accounts',
					'--config',
					writeLocalWranglerConfig(backend),
					'--local',
					'--persist-to',
					partial,
				],
			],
			{ cwd: backend, encoding: 'utf8', windowsHide: true },
		)
		if (result.status !== 0) {
			throw new FixtureError({
				message: `The backend's migrations did not apply:\n${result.stdout}${result.stderr}`,
			})
		}
		try {
			NodeFS.renameSync(partial, made)
		} catch (error) {
			if (!NodeFS.existsSync(made)) throw error
			NodeFS.rmSync(partial, { recursive: true, force: true })
		}
	}
	return NodePath.join(made, 'v3')
}

/**
 * Waits for a program the runner is starting. A Rust program is built first when its source
 * changed, which can outlast one command: the build goes on, and applying again waits for it.
 */
async function started<T>(
	label: string,
	what: string,
	check: () => Promise<T | undefined | false> | T | undefined | false,
): Promise<T> {
	try {
		return await until(what, check, { timeoutMs: START_MS })
	} catch (error) {
		if (runtime().programs[label] !== 'starting') throw error
		throw new FixtureError({
			message: `${label} is still being built. Run the same command again to keep waiting. Its progress is in ${NodePath.join(current().data, 'dev.log')}`,
		})
	}
}

/**
 * Waits for the App to open its data, which takes minutes while the machine compiles for other
 * checkouts, then checks the sign-in it tried once on the way.
 */
async function appSignedIn(name: string, index: number): Promise<void> {
	const app = { index, name }
	const label = `app:${index}`
	const log = `More is in ${NodePath.join(current().data, 'dev.log')}`
	await started(label, `${name}'s App starts`, () => answers(label))
	const startup = await until(
		`${name}'s App opens its data`,
		() => {
			const program = runtime().programs[label]
			if (program !== 'starting' && program !== 'running')
				throw new FixtureError({ message: `${name}'s App ${program} while it started. ${log}` })
			return desktop(app, (rpc) =>
				rpc.WatchStartup().pipe(
					Stream.filter((state) => state._tag !== 'Starting'),
					Stream.runHead,
					Effect.map(Option.getOrUndefined),
					Effect.timeoutOrElse({ duration: '5 seconds', orElse: () => Effect.undefined }),
				),
			).catch(() => undefined)
		},
		{ timeoutMs: START_MS },
	)
	if (startup._tag === 'Failed') {
		const { reason } = startup
		throw new FixtureError({
			message: `${name}'s App could not start: ${reason._tag === 'Unknown' ? reason.detail : reason._tag}. ${log}`,
		})
	}
	const accounts = await desktop(app, (rpc) =>
		rpc.WatchAccounts().pipe(Stream.runHead, Effect.timeout('1 minute')),
	)
	if (Option.isNone(accounts) || accounts.value.signedIn === null)
		throw new FixtureError({ message: `${name}'s App started but could not sign in. ${log}` })
}

/** One value from a Core's own database, or `undefined` while the Core has not made it yet. */
export function coreValue(dir: string, statement: string): string | undefined {
	return firstValue(NodePath.join(dir, 'db', 'core.db'), statement)
}

function firstValue(file: string, statement: string): string | undefined {
	if (!NodeFS.existsSync(file)) return undefined
	try {
		const db = new NodeSqlite.DatabaseSync(file, { readOnly: true })
		try {
			const value = Object.values(db.prepare(statement).get() ?? {})[0]
			return value === null || value === undefined ? undefined : String(value)
		} finally {
			db.close()
		}
	} catch {
		// The program is still creating its tables.
		return undefined
	}
}

/**
 * Waits for a new Core to show its pairing code and, for an owned Core, approves that code as the
 * owner and accepts the Minecraft EULA on it. This is the flow a person goes through in the App.
 */
async function pair(index: number, dir: string, owner: Account | null): Promise<Core> {
	const code = await started(`core:${index}`, `Core ${index} shows its pairing code`, () =>
		coreValue(dir, 'SELECT code FROM pairing WHERE id = 1'),
	)
	const id = await until(`Core ${index} has its id`, () =>
		coreValue(dir, 'SELECT core_id FROM core WHERE id = 1'),
	)
	const core: Core = { kind: 'core', index, dir, id, owner }
	if (!owner) return core
	await rpc(owner, 'ApproveSignInCode', { code })
	await until(
		`Core ${index} learns it belongs to ${owner.name}`,
		() => coreValue(dir, 'SELECT owner_user_id FROM core WHERE id = 1'),
		{ timeoutMs: 60_000 },
	)
	await onCore(core, (rpc) => rpc.AcceptEula())
	return core
}
