import * as NodeAssert from 'node:assert/strict'
import * as NodeTest from 'node:test'

import { startBackend } from './worker.mjs'

NodeTest.test(
	'expired sign-in flows and sessions are swept, and refreshable sessions stay',
	async () => {
		const backend = await startBackend('auth-sweep')
		try {
			await backend.account('friend')
			await backend.db
				.prepare(
					"INSERT INTO auth_flows (id,kind,user_id,expires) VALUES ('expired-flow','login_2fa','friend','2020-01-01')",
				)
				.run()
			await backend.db
				.prepare(
					"INSERT INTO sessions SELECT 'expired-session','expired-hash',user_id,created,last_login,'2020-01-01','2020-01-01',user_agent,ip FROM sessions WHERE id = 'friend'",
				)
				.run()
			await backend.db
				.prepare(
					"INSERT INTO sessions SELECT 'refreshable-session','refreshable-hash',user_id,created,last_login,'2020-01-01','2099-01-01',user_agent,ip FROM sessions WHERE id = 'friend'",
				)
				.run()
			await NodeAssert.rejects(
				backend.call('ChangePassword', { flow: 'invalid-flow' }, { token: 'mra_friend' }),
				{ _tag: 'InvalidCredentials' },
			)
			NodeAssert.equal(
				await backend.db.prepare("SELECT id FROM auth_flows WHERE id = 'expired-flow'").first(),
				null,
			)
			NodeAssert.equal(
				await backend.db.prepare("SELECT id FROM sessions WHERE id = 'expired-session'").first(),
				null,
			)
			NodeAssert.ok(
				await backend.db
					.prepare("SELECT id FROM sessions WHERE id = 'refreshable-session'")
					.first(),
			)
		} finally {
			await backend.dispose()
		}
	},
)
