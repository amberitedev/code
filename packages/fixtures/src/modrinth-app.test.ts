import * as NodeFS from 'node:fs'
import * as NodeOS from 'node:os'
import * as NodePath from 'node:path'
import * as NodeSqlite from 'node:sqlite'
import { describe, expect, it } from 'vite-plus/test'

import { modrinthAppAccount } from '../kit/modrinth-app.ts'

describe('modrinthAppAccount', () => {
	it('reads the active Minecraft account without modifying the source directory', () => {
		const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), 'modrinth-app-'))
		try {
			expect(modrinthAppAccount(dir)).toBeUndefined()

			const dbPath = NodePath.join(dir, 'app.db')
			const db = new NodeSqlite.DatabaseSync(dbPath)
			db.exec(`
				CREATE TABLE minecraft_users (uuid TEXT PRIMARY KEY, username TEXT NOT NULL, active INTEGER NOT NULL);
				INSERT INTO minecraft_users VALUES ('00000000-0000-4000-8000-000000000001', 'OldAlt', 0);
				INSERT INTO minecraft_users VALUES ('674aa5a6-2f64-4377-8742-22d3a545653a', 'TheoGib', 1);
			`)
			db.close()

			expect(modrinthAppAccount(dir)).toEqual({
				dir,
				uuid: '674aa5a6-2f64-4377-8742-22d3a545653a',
				username: 'TheoGib',
				amberiteName: 'theogib',
			})
		} finally {
			NodeFS.rmSync(dir, { force: true, recursive: true })
		}
	})
})
