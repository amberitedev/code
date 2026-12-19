import * as NodeAssert from 'node:assert/strict'
import * as NodeTest from 'node:test'

import { startBackend } from './worker.mjs'

NodeTest.test(
	'production reports a call that died to Sentry, not an expected error, without its payload',
	async () => {
		const { promise: envelope, resolve } = Promise.withResolvers()
		const backend = await startBackend('sentry', { SENTRY_ENABLED: 'true' }, async (request) => {
			resolve({ url: request.url, body: await request.text() })
			return new Response(null)
		})
		try {
			const token = 'mra_secretsession'
			// An expected error goes first, so its report would arrive before the real one.
			await NodeAssert.rejects(backend.call('GetCurrentUser', undefined, { token }), {
				_tag: 'InvalidCredentials',
			})
			await backend.db.prepare('DROP TABLE users').run()
			// A session can be named by its token, which puts one in the payload.
			const defect = await backend.call('DeleteSession', { id: 'mra_secretpath' }, { token }).then(
				() => NodeAssert.fail('the call answered'),
				(error) => error,
			)
			NodeAssert.equal(defect.message, 'An internal error occurred')
			NodeAssert.doesNotMatch(JSON.stringify(defect), /users|secret/)
			const { url, body } = await envelope
			NodeAssert.match(url, /^https:\/\/[^/]+\.ingest\.de\.sentry\.io\/api\/\d+\/envelope\//)
			const event = JSON.parse(body.split('\n')[2])
			NodeAssert.deepEqual(event.request, {
				method: 'POST',
				url: 'http://localhost/rpc/DeleteSession',
			})
			// The D1 error under the `SqlError` the call died with.
			NodeAssert.match(event.exception.values[0].value, /no such table: users/)
			NodeAssert.doesNotMatch(body, /secret/)
		} finally {
			await backend.dispose()
		}
	},
)
