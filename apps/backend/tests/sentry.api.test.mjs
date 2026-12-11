import assert from 'node:assert/strict'
import test from 'node:test'

import { startBackend } from './worker.mjs'

test('production reports a call that died to Sentry, not an expected error, without its payload', async () => {
	const { promise: envelope, resolve } = Promise.withResolvers()
	const backend = await startBackend('sentry', { SENTRY_ENABLED: 'true' }, async (request) => {
		resolve({ url: request.url, body: await request.text() })
		return new Response(null)
	})
	try {
		const token = 'mra_secretsession'
		// An expected error goes first, so its report would arrive before the real one.
		await assert.rejects(backend.call('GetCurrentUser', undefined, { token }), {
			_tag: 'InvalidCredentials',
		})
		await backend.db.prepare('DROP TABLE users').run()
		// A session can be named by its token, which puts one in the payload.
		const defect = await backend.call('DeleteSession', { id: 'mra_secretpath' }, { token }).then(
			() => assert.fail('the call answered'),
			(error) => error,
		)
		assert.equal(defect.message, 'An internal error occurred')
		assert.doesNotMatch(JSON.stringify(defect), /users|secret/)
		const { url, body } = await envelope
		assert.match(url, /^https:\/\/[^/]+\.ingest\.de\.sentry\.io\/api\/\d+\/envelope\//)
		const event = JSON.parse(body.split('\n')[2])
		assert.deepEqual(event.request, { method: 'POST', url: 'http://localhost/rpc/DeleteSession' })
		// The D1 error under the `SqlError` the call died with.
		assert.match(event.exception.values[0].value, /no such table: users/)
		assert.doesNotMatch(body, /secret/)
	} finally {
		await backend.dispose()
	}
})
