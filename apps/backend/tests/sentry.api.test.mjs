import assert from 'node:assert/strict'
import test from 'node:test'

import { startBackend } from './worker.mjs'

test('production reports a thrown error to Sentry, not an expected one, with tokens redacted and no query', async () => {
	const { promise: envelope, resolve } = Promise.withResolvers()
	const backend = await startBackend('sentry', { SENTRY_ENABLED: 'true' }, async (request) => {
		resolve({ url: request.url, body: await request.text() })
		return new Response(null)
	})
	try {
		const headers = { authorization: 'Bearer mra_secretsession' }
		// An expected error goes first, so its report would arrive before the real one.
		assert.equal((await backend.fetch('http://localhost/v2/user', { headers })).status, 401)
		await backend.db.prepare('DROP TABLE users').run()
		// A session can be named by its token, which puts one in the path.
		const response = await backend.fetch(
			'http://localhost/v2/session/mra_secretpath?code=amc_secretkey',
			{ method: 'DELETE', headers },
		)
		assert.equal(response.status, 500)
		assert.deepEqual(await response.json(), {
			error: 'internal_error',
			description: 'An internal error occurred',
		})
		const { url, body } = await envelope
		assert.match(url, /^https:\/\/[^/]+\.ingest\.de\.sentry\.io\/api\/\d+\/envelope\//)
		const event = JSON.parse(body.split('\n')[2])
		assert.deepEqual(event.request, {
			method: 'DELETE',
			url: 'http://localhost/v2/session/[redacted]',
		})
		assert.match(event.exception.values[0].value, /no such table: users/)
		assert.doesNotMatch(body, /secret/)
	} finally {
		await backend.dispose()
	}
})
