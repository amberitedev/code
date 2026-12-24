import { D1Client } from '@effect/sql-d1/D1Client'
import { Forbidden, InvalidInput, SqlAnswer } from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { nowIso } from './common/time'

import { newUser } from './accounts/minecraft'
import { accountLock, findUser, newSessionFor } from './common/auth'
import { digest, randomId } from './common/crypto'
import type { Handlers } from './served'

/** The part of a `D1Result` the dev runner reads, which `.raw` types as unknown. */
const D1Answer = Schema.Struct({
	results: SqlAnswer.fields.rows,
	meta: Schema.Struct({ changes: SqlAnswer.fields.changes }),
})
const decodeD1Answer = Schema.decodeUnknownEffect(D1Answer)

/** The Minecraft account of the scenario account `username`, which a dev App signs in with too. */
const scenarioMinecraft = Effect.fn('dev.scenarioMinecraft')(function* (username: string) {
	const hash = yield* digest(`amberite scenario:${username.toLowerCase()}`)
	// Version 4, as Mojang's are: the App refuses an id that is not a valid UUID.
	const id = [
		hash.slice(0, 8),
		hash.slice(8, 12),
		`4${hash.slice(13, 16)}`,
		`8${hash.slice(17, 20)}`,
	]
	return {
		id: `${id.join('-')}-${hash.slice(20, 32)}`,
		name: username,
		named: yield* nowIso,
	}
})

/** The dev runner's calls. `DevAuth` answers `NotFound` outside a local dev backend. */
export const devHandlers = {
	Session: Effect.fn('dev.Session')(function* ({ username }, { headers }) {
		const existing = yield* findUser(username)
		if (existing && !existing.is_dev) return yield* Forbidden.of('scenarioLogin')
		if (existing && (yield* accountLock(existing.id))) return yield* Forbidden.of('accountLocked')
		const id = existing?.id ?? (yield* randomId())
		const { session, insert } = yield* newSessionFor(headers, id, null)
		const sql = yield* D1Client
		yield* Effect.orDie(
			sql.batch([
				...(existing ? [] : yield* newUser(id, yield* scenarioMinecraft(username), true)),
				insert,
			]),
		)
		return session
	}),
	Sql: Effect.fn('dev.Sql')(function* ({ sql: text, params }) {
		const sql = yield* D1Client
		const { results, meta } = yield* sql.unsafe(text, params).raw.pipe(
			// The statement is the caller's own, so its mistake goes back to them in full.
			Effect.catchTags({
				SqlError: ({ reason }) =>
					Effect.fail(
						new InvalidInput({
							message: reason.cause instanceof Error ? reason.cause.message : reason.message,
						}),
					),
			}),
			Effect.flatMap((raw) => Effect.orDie(decodeD1Answer(raw))),
		)
		return { rows: results, changes: meta.changes }
	}),
} satisfies Handlers
