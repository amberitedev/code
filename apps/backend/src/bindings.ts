// Every binding of the Worker, named once. `alchemy.run.ts` deploys them, the dev runner and the
// fixtures run the Worker locally with them (`writeLocalWranglerConfig`), and the API tests start
// Miniflare from them. Plain data the Worker never imports, so Node can load it as it is.

import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

export const worker = {
	main: 'src/index.ts',
	compatibilityDate: '2026-07-14',
	compatibilityFlags: ['nodejs_compat'],
	/**
	 * Served without running the Worker, so they cost no requests. `core/keys.json` is the public
	 * half of the ticket keys; see README.md.
	 */
	assets: 'public',
} as const

/** D1 databases by binding: the local name, and the migrations every stage applies. */
export const databases = { DB: { name: 'accounts', migrations: 'migrations' } } as const

/** R2 buckets by binding, by their local name. */
export const buckets = { FILES: 'shared-files' } as const

/** Durable Object namespaces by binding, with the class `src/index.ts` exports for each. */
export const durableObjects = {
	FRIENDS: 'FriendsHub',
	CORE_SIGN_IN: 'CoreSignIn',
	CORE_LINK: 'CoreLink',
} as const

/**
 * Writes the wrangler config that runs the Worker locally, for `wrangler dev` and
 * `wrangler d1 migrations apply --local`, and returns its path. `backend` is this package's folder.
 */
export function writeLocalWranglerConfig(backend: string): string {
	const path = (relative: string) => NodePath.join(backend, relative)
	const config = {
		name: 'amberite-backend-local',
		main: path(worker.main),
		compatibility_date: worker.compatibilityDate,
		compatibility_flags: worker.compatibilityFlags,
		assets: { directory: path(worker.assets) },
		d1_databases: Object.entries(databases).map(([binding, database], index) => ({
			binding,
			database_name: database.name,
			// Local data is kept by this id, so it never changes.
			database_id: `00000000-0000-0000-0000-${String(index + 1).padStart(12, '0')}`,
			migrations_dir: path(database.migrations),
		})),
		r2_buckets: Object.entries(buckets).map(([binding, name]) => ({ binding, bucket_name: name })),
		durable_objects: {
			bindings: Object.entries(durableObjects).map(([name, className]) => ({
				name,
				class_name: className,
			})),
		},
		migrations: [{ tag: 'v1', new_sqlite_classes: Object.values(durableObjects) }],
	}
	const file = path('.wrangler/local.json')
	const text = JSON.stringify(config, null, '\t')
	if (NodeFS.existsSync(file) && NodeFS.readFileSync(file, 'utf8') === text) return file
	// Moved into place, so a wrangler starting beside another writer never reads half a file.
	const partial = `${file}.${process.pid}`
	NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true })
	NodeFS.writeFileSync(partial, text)
	NodeFS.renameSync(partial, file)
	return file
}
