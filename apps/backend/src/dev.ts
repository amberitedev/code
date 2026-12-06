import type { OutboxEmail, SqlAnswer } from '@amberite/contracts/schema/backend'
import { usernameProblem } from '@amberite/shared/username'
import { Cause, Effect, Exit } from 'effect'

import { findUser, issueSession } from './common/auth'
import { hashPassword, randomId } from './common/crypto'
import { invalid, invalidCredentials, refuse } from './common/failure'
import { Db } from './common/services'
import type { Handlers } from './served'

/** The dev runner's calls. `DevAuth` answers `not_found` outside a local dev backend. */
export const devHandlers = {
	Session: ({ username }, { headers }) =>
		Effect.gen(function* () {
			const problem = usernameProblem(username)
			if (problem) return yield* invalid(problem)
			let user = yield* findUser(username)
			if (user && !user.is_dev)
				return yield* refuse('forbidden', 'Scenario login cannot access a real account')
			if (!user) {
				const db = yield* Db
				yield* db.run(
					'INSERT INTO users (id,username,email,created,is_dev,email_verified,password_hash) VALUES (?,?,?,?,1,1,?)',
					randomId(),
					username,
					`${username}@scenario.invalid`,
					new Date().toISOString(),
					yield* Effect.promise(() => hashPassword(`Scenario-${username}-Local-only!`)),
				)
				user = yield* findUser(username)
			}
			if (!user) return yield* invalidCredentials()
			return yield* issueSession(headers, user.id)
		}),
	Outbox: () =>
		Effect.flatMap(Db, (db) =>
			db.all<OutboxEmail>('SELECT * FROM email_outbox ORDER BY created DESC LIMIT 100'),
		),
	Sql: ({ sql, params }) =>
		Effect.gen(function* () {
			const db = yield* Db
			const result = yield* Effect.exit(
				Effect.promise(() => db.prepare(sql, ...params).all<SqlAnswer['rows'][number]>()),
			)
			if (Exit.isFailure(result)) {
				// The statement is the caller's own, so its mistake goes back to them in full.
				const error = Cause.squash(result.cause)
				return yield* invalid(error instanceof Error ? error.message : String(error))
			}
			return { rows: result.value.results, changes: result.value.meta.changes }
		}),
} satisfies Handlers
