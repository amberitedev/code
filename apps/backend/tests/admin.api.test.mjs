import * as NodeAssert from 'node:assert/strict'
import * as NodeTest from 'node:test'

import { startBackend } from './worker.mjs'

NodeTest.test(
	'admins lock accounts and end their sessions, and dev calls need the secret',
	async () => {
		const backend = await startBackend('admin-contract', { LOCAL_DEV_SECRET: 'dev-secret' })
		try {
			const { db, session } = backend
			for (const [id, role] of [
				['admin', 'admin'],
				['moderator', 'moderator'],
				['member', 'developer'],
			])
				await backend.account(id, role)
			const as = (user) => ({ token: `mra_${user}` })
			const refused = (promise, _tag) => NodeAssert.rejects(promise, { _tag })
			const { call } = backend

			await refused(call('LockUser', { id: 'member', reason: 'proof' }, as('member')), 'Forbidden')
			await refused(
				call('LockUser', { id: 'member', reason: 'proof' }, as('moderator')),
				'Forbidden',
			)
			await refused(
				call('LockUser', { id: 'moderator', reason: 'proof' }, as('admin')),
				'Forbidden',
			)
			await call('LockUser', { id: 'member', reason: 'proof' }, as('admin'))
			NodeAssert.equal(
				await db.prepare("SELECT id FROM sessions WHERE user_id = 'member'").first(),
				null,
			)
			await session('member')
			await refused(call('GetCurrentUser', undefined, as('member')), 'AccountLocked')
			NodeAssert.equal((await call('GetUser', { id: 'member' }, as('admin'))).lock.reason, 'proof')
			NodeAssert.equal((await call('GetUser', { id: 'member' }, as('member'))).lock, undefined)
			// Staff see every lock in a full page of users within one invocation's limits.
			const others = Array.from({ length: 99 }, (_, index) => `user-${index}`)
			await db.batch(
				others.map((id) =>
					db
						.prepare('INSERT INTO users (id,username,main_minecraft,created) VALUES (?,?,?,?)')
						.bind(id, id, id, '2026-01-01'),
				),
			)
			const page = await call('GetUsers', { ids: ['member', ...others] }, as('moderator'))
			NodeAssert.equal(page.length, 100)
			NodeAssert.deepEqual(
				page.filter((user) => user.lock).map((user) => [user.id, user.lock.reason]),
				[['member', 'proof']],
			)
			await call('UnlockUser', { id: 'member' }, as('admin'))
			await call('GetCurrentUser', undefined, as('member'))
			await call('RevokeUserSessions', { id: 'member' }, as('admin'))
			await refused(call('GetCurrentUser', undefined, as('member')), 'InvalidCredentials')

			const dev = (tag, payload, secret) =>
				call(tag, payload, { headers: secret ? { 'x-local-dev-secret': secret } : {} })
			await refused(dev('Session', { username: 'scenario' }), 'NotFound')
			await refused(dev('Session', { username: 'scenario' }, 'wrong'), 'NotFound')
			await refused(dev('Session', { username: 'member' }, 'dev-secret'), 'Forbidden')
			const scenario = await dev('Session', { username: 'scenario' }, 'dev-secret')
			NodeAssert.equal(
				(await call('GetCurrentUser', undefined, { token: scenario.session })).username,
				'scenario',
			)

			// A dev fixture's way to the database is as closed as the dev sign-in.
			const rename = {
				sql: 'UPDATE users SET bio = ? WHERE username = ?',
				params: ['bent', 'scenario'],
			}
			await refused(dev('Sql', rename), 'NotFound')
			await refused(dev('Sql', rename, 'wrong'), 'NotFound')
			NodeAssert.deepEqual(await dev('Sql', rename, 'dev-secret'), { rows: [], changes: 1 })
			const read = { sql: 'SELECT bio FROM users WHERE username = ?', params: ['scenario'] }
			NodeAssert.deepEqual((await dev('Sql', read, 'dev-secret')).rows, [{ bio: 'bent' }])
			await NodeAssert.rejects(
				dev('Sql', { sql: 'SELECT nope FROM users', params: [] }, 'dev-secret'),
				{
					_tag: 'InvalidInput',
					message: /no such column: nope/,
				},
			)
		} finally {
			await backend.dispose()
		}
	},
)
