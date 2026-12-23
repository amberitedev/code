import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'

import { buckets, databases, durableObjects, worker } from '../apps/backend/src/bindings.ts'

/** In the local backend's storage folder: the `schemaStamp` its database was last brought up to. */
export const SCHEMA_STAMP = 'migrations.stamp'

/** Names the schema every migration of the backend adds up to. */
export function schemaStamp(backend: string): string {
	const migrations = NodePath.join(backend, 'migrations')
	const stamp = NodeCrypto.createHash('sha256')
	for (const file of NodeFS.readdirSync(migrations).sort()) {
		stamp
			.update(file)
			.update('\0')
			.update(NodeFS.readFileSync(NodePath.join(migrations, file)))
	}
	return stamp.digest('hex')
}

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
