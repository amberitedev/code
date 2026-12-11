import { D1Client } from '@effect/sql-d1/D1Client'
import { Forbidden, InvalidInput, OutboxEmail, SqlAnswer } from '@amberite/contracts/backend'
import { usernameProblem } from '@amberite/shared/username'
import { Effect, Schema } from 'effect'
import { SqlSchema } from 'effect/sql'

import { findUser, issueSession } from './common/auth'
import { hashPassword, randomId } from './common/crypto'
import { run } from './common/services'
import type { Handlers } from './served'

/** The part of a `D1Result` the dev runner reads, which `.raw` types as unknown. */
const D1Answer = Schema.Struct({
	results: SqlAnswer.fields.rows,
	meta: Schema.Struct({ changes: SqlAnswer.fields.changes }),
})

/** The newest emails the backend would have sent. */
const outbox = SqlSchema.findAll({
	Request: Schema.Void,
	Result: OutboxEmail,
	execute: () =>
		Effect.flatMap(
			D1Client,
			(sql) => sql`SELECT * FROM email_outbox ORDER BY created DESC LIMIT 100`,
		),
})

/** The dev runner's calls. `DevAuth` answers `NotFound` outside a local dev backend. */
export const devHandlers = {
	Session: ({ username }, { headers }) =>
		Effect.gen(function* () {
			const problem = usernameProblem(username)
			if (problem) return yield* new InvalidInput({ message: problem })
			let user = yield* findUser(username)
			if (user && !user.is_dev)
				return yield* new Forbidden({ message: 'Scenario login cannot access a real account' })
			if (!user) {
				yield* run`INSERT INTO users (id,username,email,created,is_dev,email_verified,password_hash) VALUES (${randomId()},${username},${`${username}@scenario.invalid`},${new Date().toISOString()},1,1,${yield* Effect.promise(() => hashPassword(`Scenario-${username}-Local-only!`))})`
				user = yield* findUser(username)
			}
			if (!user) return yield* Effect.die(new Error('The scenario account is gone'))
			return yield* issueSession(headers, user.id).pipe(
				Effect.catchTag('AccountLocked', (locked) =>
					Effect.fail(new Forbidden({ message: locked.message })),
				),
			)
		}),
	Outbox: () => Effect.orDie(outbox()),
	Sql: ({ sql: text, params }) =>
		Effect.gen(function* () {
			const sql = yield* D1Client
			const { results, meta } = yield* sql.unsafe(text, params).raw.pipe(
				// The statement is the caller's own, so its mistake goes back to them in full.
				Effect.catchTag('SqlError', ({ reason }) =>
					Effect.fail(
						new InvalidInput({
							message: reason.cause instanceof Error ? reason.cause.message : reason.message,
						}),
					),
				),
				Effect.flatMap((raw) => Effect.orDie(Schema.decodeUnknownEffect(D1Answer)(raw))),
			)
			return { rows: results, changes: meta.changes }
		}),
} satisfies Handlers
