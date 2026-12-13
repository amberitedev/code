import { type StoreHost, Unavailable } from '@amberite/contracts/backend'
import { iso } from '../common/time'
import {
	type FetchTicket,
	type PullTicket,
	type SessionTicket,
	type StoreTicket,
	TICKET_ISSUER,
} from '@amberite/contracts/schema/protocol'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'

import { randomId } from '../common/crypto'
import { Bindings } from '../common/services'

// Tickets (`contracts::tickets`): short Ed25519 JWTs a Core verifies with the public keys in
// `public/core/keys.json`. The private key is the `TICKET_KEY` secret, an Ed25519 JWK with its
// `kid`; README.md says how to make one and how to rotate it.

const SESSION_TTL_S = 5 * 60
const STORE_TTL_S = 60 * 60
const FETCH_TTL_S = 6 * 60 * 60
const PULL_TTL_S = 24 * 60 * 60

interface SigningKey {
	kid: string
	key: CryptoKey
}

// Imported once per isolate. Keyed by the secret so a rotated secret is picked up.
let cached: { secret: string; key: Promise<SigningKey> } | undefined

const signingKey = Effect.gen(function* () {
	const secret = (yield* Bindings).TICKET_KEY
	if (!secret)
		return yield* new Unavailable({ message: 'This backend has no ticket key configured' })
	if (cached?.secret !== secret) cached = { secret, key: importKey(secret) }
	const { key } = cached
	return yield* Effect.promise(() => key)
})

async function importKey(secret: string): Promise<SigningKey> {
	const { kid, kty, crv, x, d }: Record<string, unknown> = JSON.parse(secret)
	if (
		typeof kid !== 'string' ||
		typeof x !== 'string' ||
		typeof d !== 'string' ||
		kty !== 'OKP' ||
		crv !== 'Ed25519'
	)
		throw new Error('TICKET_KEY must be an Ed25519 JWK with a kid')
	const key = await crypto.subtle.importKey('jwk', { kty, crv, x, d }, 'Ed25519', false, ['sign'])
	return { kid, key }
}

const base64url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '')
const encodeJson = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)))

type Ticket = SessionTicket | StoreTicket | FetchTicket | PullTicket

/** `claims` signed, good for `ttl` seconds from now. */
const sign = Effect.fn('cores.tickets.sign')(function* <T extends Ticket>(
	claims: Omit<T, 'iss' | 'iat' | 'exp' | 'jti'>,
	ttl: number,
) {
	const { kid, key } = yield* signingKey
	const iat = Math.floor((yield* Clock.currentTimeMillis) / 1000)
	const body = { iss: TICKET_ISSUER, ...claims, iat, exp: iat + ttl, jti: randomId(32) }
	const signed = `${encodeJson({ alg: 'EdDSA', typ: 'JWT', kid })}.${encodeJson(body)}`
	const signature = yield* Effect.promise(() =>
		crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(signed)),
	)
	return {
		ticket: `${signed}.${base64url(new Uint8Array(signature))}`,
		expires: iso(body.exp * 1000),
	}
})

// A backend without a ticket key serves no share at all, so outside `IssueTicket` a missing key
// is a defect, not the caller's error.

export const storeTicket = (coreId: string, root: string, bytes: number) =>
	Effect.orDie(sign<StoreTicket>({ kind: 'store', aud: coreId, root, bytes }, STORE_TTL_S))

export const fetchTicket = (coreIds: readonly string[], root: string) =>
	Effect.orDie(
		Effect.map(
			sign<FetchTicket>({ kind: 'fetch', aud: coreIds, root }, FETCH_TTL_S),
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
		sign<PullTicket>(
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
		sign<SessionTicket>(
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
