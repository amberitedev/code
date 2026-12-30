#!/usr/bin/env node

// `vp run sqlx:prepare`: writes the `.sqlx` folders of the engine, sync and the App again, after a
// query or a migration changed. Each crate's queries are checked against a database made from its
// own migrations, and sync's against the App's, where its tables are. Uses this checkout's `target`, so run no other Cargo command here meanwhile.

import * as NodeChildProcess from 'node:child_process'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as NodeSqlite from 'node:sqlite'
import * as NodeURL from 'node:url'

const root = NodePath.resolve(NodeURL.fileURLToPath(new URL('..', import.meta.url)))
type Crate = {
	readonly name: string
	readonly dir: string
	/** Touched so the query macros run again. */
	readonly entry: string
	/** The crate whose migrations make its tables, when that is another. */
	readonly migrations?: string
}
const engine: Crate = { name: 'engine', dir: 'packages/engine', entry: 'src/lib.rs' }
const sync: Crate = {
	name: 'sync',
	dir: 'packages/sync',
	entry: 'src/lib.rs',
	migrations: 'apps/desktop',
}
const app: Crate = { name: 'amberite-app', dir: 'apps/desktop', entry: 'src/main.rs' }
const databases = NodePath.join(root, 'target', 'sqlx')
NodeFS.mkdirSync(databases, { recursive: true })
// The App's build only checks that the frontend's build folder exists.
NodeFS.mkdirSync(NodePath.join(root, 'apps', 'app', 'dist'), { recursive: true })

/** `cargo check` of one crate. `database` is where its queries are checked, none for offline. */
function check(crate: Crate, database?: string): boolean {
	const online = database && {
		DATABASE_URL: `sqlite:${database.replaceAll('\\', '/')}`,
		SQLX_OFFLINE: 'false',
		SQLX_OFFLINE_DIR: NodePath.join(root, crate.dir, '.sqlx'),
	}
	const run = NodeChildProcess.spawnSync('cargo', ['check', '-p', crate.name, '--all-targets'], {
		cwd: root,
		env: { ...process.env, ...(online || { SQLX_OFFLINE: 'true' }) },
		stdio: 'inherit',
	})
	return run.status === 0
}

for (const crate of [engine, sync, app]) {
	const database = NodePath.join(databases, `${crate.name}.db`)
	NodeFS.rmSync(database, { force: true })
	const db = new NodeSqlite.DatabaseSync(database)
	const migrations = NodePath.join(root, crate.migrations ?? crate.dir, 'migrations')
	for (const file of NodeFS.readdirSync(migrations).sort()) {
		if (file.endsWith('.sql')) db.exec(NodeFS.readFileSync(NodePath.join(migrations, file), 'utf8'))
	}
	db.close()
	const offline = NodePath.join(root, crate.dir, '.sqlx')
	NodeFS.mkdirSync(offline, { recursive: true })
	for (const file of NodeFS.readdirSync(offline)) {
		if (/^query-.*\.json$/.test(file)) NodeFS.rmSync(NodePath.join(offline, file))
	}
	const now = new Date()
	NodeFS.utimesSync(NodePath.join(root, crate.dir, crate.entry), now, now)
}

if (!check(engine, NodePath.join(databases, 'engine.db'))) process.exit(1)
// The first check compiles what a crate depends on from the files just written, so the second
// compiles only that crate against its own database. The crate's own queries fail in the first.
for (const crate of [sync, app]) {
	check(crate)
	if (!check(crate, NodePath.join(databases, `${crate.name}.db`))) process.exit(1)
}
