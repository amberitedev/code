#!/usr/bin/env node

// `vp run sqlx:prepare`: writes the `.sqlx` folders of the instances, the engine, sync and the App
// again, after a query or a migration changed. Each crate's queries are checked against a database
// made from its own migrations, the instances' against the engine's and sync's against the App's,
// where their tables are. It is the build of `check`, so it compiles only what changed since then,
// and it changes nothing when that build fails.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeSqlite from 'node:sqlite'

import { resolveWorktreePaths } from './dev-runner.ts'
import { prewarm } from './prewarm.ts'

type Crate = {
	readonly name: string
	readonly dir: string
	/** Touched so the query macros run again. */
	readonly entry: string
	/** The crate whose migrations make its tables, when that is another. */
	readonly migrations?: string
}
const crates: ReadonlyArray<Crate> = [
	{
		name: 'instances',
		dir: 'packages/instances',
		entry: 'src/lib.rs',
		migrations: 'packages/engine',
	},
	{ name: 'engine', dir: 'packages/engine', entry: 'src/lib.rs' },
	{ name: 'sync', dir: 'packages/sync', entry: 'src/lib.rs', migrations: 'apps/desktop' },
	{ name: 'amberite-app', dir: 'apps/desktop', entry: 'src/main.rs' },
]

const paths = resolveWorktreePaths()
const root = paths.worktree
const isQuery = (file: string) => /^query-.*\.json$/.test(file)
/** Where the build writes a crate's queries. */
const written = (crate: Crate) => NodePath.join(root, 'target', 'sqlx', crate.name)
/** sqlx reads a crate's own `.env`, which gives every crate in one build its own database. */
const settings = (crate: Crate) => NodePath.join(root, crate.dir, '.env')

for (const crate of crates) {
	const folder = written(crate)
	NodeFS.rmSync(folder, { recursive: true, force: true })
	NodeFS.mkdirSync(folder, { recursive: true })
	const database = `${folder}.db`
	NodeFS.rmSync(database, { force: true })
	const db = new NodeSqlite.DatabaseSync(database)
	const migrations = NodePath.join(root, crate.migrations ?? crate.dir, 'migrations')
	for (const file of NodeFS.readdirSync(migrations).sort()) {
		if (file.endsWith('.sql')) db.exec(NodeFS.readFileSync(NodePath.join(migrations, file), 'utf8'))
	}
	db.close()
	const slashes = (path: string) => path.replaceAll('\\', '/')
	NodeFS.writeFileSync(
		settings(crate),
		`DATABASE_URL='sqlite:${slashes(database)}'\nSQLX_OFFLINE_DIR='${slashes(folder)}'\n`,
	)
	const now = new Date()
	NodeFS.utimesSync(NodePath.join(root, crate.dir, crate.entry), now, now)
}

const { DATABASE_URL: _, SQLX_OFFLINE_DIR: __, ...env } = process.env
let built = false
try {
	const build = NodeChildProcess.spawnSync(
		prewarm(paths),
		['check', ...crates.map((crate) => crate.name)],
		{ cwd: root, env: { ...env, SQLX_OFFLINE: 'false' }, stdio: 'inherit' },
	)
	built = build.status === 0
} finally {
	for (const crate of crates) NodeFS.rmSync(settings(crate), { force: true })
}
if (!built) process.exit(1)

for (const crate of crates) {
	const saved = NodePath.join(root, crate.dir, '.sqlx')
	NodeFS.mkdirSync(saved, { recursive: true })
	const queries = NodeFS.readdirSync(written(crate)).filter(isQuery)
	// Every crate has queries, so none means the build did not run them again.
	if (queries.length === 0) throw new Error(`No queries were written for ${crate.name}.`)
	for (const file of NodeFS.readdirSync(saved).filter(isQuery)) {
		if (!queries.includes(file)) NodeFS.rmSync(NodePath.join(saved, file))
	}
	for (const file of queries) {
		NodeFS.copyFileSync(NodePath.join(written(crate), file), NodePath.join(saved, file))
	}
}
