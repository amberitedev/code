import { type StoreHost, Unavailable } from '@amberite/contracts/backend'
import { iso } from '../common/time'
import {
	FetchTicket,
	PullTicket,
	SessionTicket,
	StoreTicket,
	TICKET_ISSUER,
} from '@amberite/contracts/tickets'
import * as Clock from 'effect/Clock'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Jwk from 'effect/jose/Jwk'
import * as Jwt from 'effect/jose/Jwt'
import * as Layer from 'effect/Layer'
import * as Redacted from 'effect/Redacted'
import * as Schema from 'effect/Schema'

import { randomId } from '../common/crypto'
import { Bindings } from '../common/services'

// Tickets (`@amberite/contracts/tickets`): short Ed25519 JWTs a Core verifies with the public
// keys in `public/core/keys.json`. The private key is the `TICKET_KEY` secret, an Ed25519 JWK with
// its `kid`; README.md says how to make one and how to rotate it.

const SESSION_TTL_S = 5 * 60
const STORE_TTL_S = 60 * 60
const FETCH_TTL_S = 6 * 60 * 60
const PULL_TTL_S = 24 * 60 * 60

/** The `TICKET_KEY` secret, imported the first time an isolate signs. */
export class TicketKey extends Context.Service<
	TicketKey,
	Effect.Effect<Jwk.PrivateKey, Unavailable>
>()('@amberite/backend/cores/tickets/TicketKey') {
	static readonly layer = Layer.effect(
		TicketKey,
		Effect.gen(function* () {
			const secret = (yield* Bindings).TICKET_KEY
			return yield* Effect.cached(secret ? importKey(secret) : Unavailable.of('noTicketKey'))
		}),
	)
}

const decodeJwk = Schema.decodeUnknownEffect(Schema.fromJsonString(Jwk.PrivateJwk))

// The secret must never reach an error, so a malformed one dies with this text alone.
const importKey = (secret: string) =>
	decodeJwk(secret).pipe(
		Effect.filterOrFail((jwk) => jwk.kid !== undefined),
		Effect.flatMap((jwk) => Jwk.importPrivate(Redacted.make(jwk), 'EdDSA')),
		Effect.catch(() => Effect.die('TICKET_KEY must be an Ed25519 JWK with a kid')),
	)

type Ticket = SessionTicket | StoreTicket | FetchTicket | PullTicket

/** `claims` signed, good for `ttl` seconds from now. */
const sign = Effect.fn('cores.tickets.sign')(function* <T extends Ticket>(
	schema: Schema.Codec<T>,
	claims: Omit<T, 'iss' | 'iat' | 'exp' | 'jti'>,
	ttl: number,
) {
	const key = yield* yield* TicketKey
	const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000)
	const exp = iat + ttl
	const jti = yield* randomId(32)
	const ticket = yield* Effect.orDie(
		Jwt.sign(schema, { iss: TICKET_ISSUER, ...claims, iat, exp, jti } as T, key, { typ: 'JWT' }),
	)
	return { ticket: Redacted.value(ticket), expires: iso(exp * 1000) }
})

// A backend without a ticket key serves no share at all, so outside `IssueTicket` a missing key
// is a defect, not the caller's error.

export const storeTicket = (coreId: string, root: string, bytes: number) =>
	Effect.orDie(sign(StoreTicket, { kind: 'store', aud: coreId, root, bytes }, STORE_TTL_S))

export const fetchTicket = (coreIds: readonly string[], root: string) =>
	Effect.orDie(
		Effect.map(
			sign(FetchTicket, { kind: 'fetch', aud: coreIds, root }, FETCH_TTL_S),
			(signed) => signed.ticket,
		),
	)

/** A ticket for `coreId` to copy `root` from `source`, which holds it. */
export const pullTicket = Effect.fn('cores.tickets.pullTicket')(function* (
	coreId: string,
	root: string,
	source: StoreHost,
) {
	const ticket = yield* fetchTicket([source.id], root)
	const pull = yield* Effect.orDie(
		sign(
			PullTicket,
			{
				kind: 'pull',
				aud: coreId,
				root,
				source: {
					core: {
						id: source.id,
						address: source.address,
						public_address: source.publicAddress,
						cert_fingerprint: source.certFingerprint,
					},
					ticket,
				},
			},
			PULL_TTL_S,
		),
	)
	return pull.ticket
})

/** A session ticket for `user` to call one of their Cores. */
export const sessionTicket = (
	user: { id: string; username: string; avatar_url: string | null },
	coreId: string,
) =>
	Effect.map(
		sign(
			SessionTicket,
			{
				kind: 'session',
				sub: user.id,
				name: user.username,
				avatar_url: user.avatar_url,
				aud: coreId,
			},
			SESSION_TTL_S,
		),
		({ ticket }) => ({ ticket }),
	)
