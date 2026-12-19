// Tickets: short Ed25519 JWTs the backend signs and a Core verifies with the backend's public keys.

import * as Schema from 'effect/Schema'
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from 'effect/http-api'

import { Sha256 } from './store'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** The `iss` of every ticket the backend signs. */
export const TICKET_ISSUER = 'amberite'

/** Where the backend serves its ticket keys as a static file, a `PublicKeys`. */
export const TICKET_KEYS_PATH = '/core/keys.json'

export const TicketKind = Schema.Literals(['session', 'store', 'fetch', 'pull'])
export type TicketKind = typeof TicketKind.Type

/** The Core a ticket is for, or the Cores it may be used at. */
export const Audience = Schema.Union([Schema.String, Schema.Array(Schema.String)])
export type Audience = typeof Audience.Type

/** What every ticket carries besides its kind's own claims. Times are unix seconds. */
const claims = {
	iss: Schema.String,
	iat: Schema.Int,
	exp: Schema.Int,
	/** Random one-time id. */
	jti: Schema.String,
}

/** What a Core checks of any ticket before it reads the claims of the kind it needs. */
export const TicketCommon = Schema.Struct({
	...claims,
	kind: TicketKind,
	aud: Audience,
	/** The version's hash, on every ticket but a session's. */
	root: Schema.optionalKey(Schema.String),
})
export type TicketCommon = typeof TicketCommon.Type

/** The App signs in to one Core as one user. Five minutes, one use. */
export const SessionTicket = Schema.Struct({
	...claims,
	kind: Schema.Literal('session'),
	/** The user id. */
	sub: Schema.String,
	name: Schema.String,
	avatar_url: Schema.NullOr(Schema.String),
	/** The Core it is for. */
	aud: Schema.String,
})
export type SessionTicket = typeof SessionTicket.Type

/** The owner's App uploads one version of at most `bytes` to the Core in `aud`. */
export const StoreTicket = Schema.Struct({
	...claims,
	kind: Schema.Literal('store'),
	aud: Audience,
	/** The version's hash. */
	root: Sha256,
	bytes: Count,
})
export type StoreTicket = typeof StoreTicket.Type

/** A member's App reads one version from any of the Cores in `aud`. */
export const FetchTicket = Schema.Struct({
	...claims,
	kind: Schema.Literal('fetch'),
	aud: Audience,
	/** The version's hash. */
	root: Sha256,
})
export type FetchTicket = typeof FetchTicket.Type

/** A Core as a caller reaches its store. */
export const StoreHost = Schema.Struct({
	id: Schema.String,
	/** `https://ip:port` on its own network. */
	address: Schema.String,
	/** `https://ip:port` from the internet, once known. */
	publicAddress: Schema.NullOr(Schema.String),
	/** SHA-256 of its certificate, lowercase hex. The only certificate a caller accepts there. */
	certFingerprint: Schema.String,
})
export type StoreHost = typeof StoreHost.Type

/** Where a pull copies from, and a fetch ticket for it there. */
export const PullSource = Schema.Struct({
	core: StoreHost,
	ticket: Schema.String,
})
export type PullSource = typeof PullSource.Type

/** The Core in `aud` copies one version from `source`. */
export const PullTicket = Schema.Struct({
	...claims,
	kind: Schema.Literal('pull'),
	aud: Audience,
	/** The version's hash. */
	root: Sha256,
	source: PullSource,
})
export type PullTicket = typeof PullTicket.Type

/** One Ed25519 public key as a JWK. */
export const PublicKey = Schema.Struct({
	/** Always `OKP`. */
	kty: Schema.String,
	/** Always `Ed25519`. */
	crv: Schema.String,
	/** The id a ticket names in its `kid` header. */
	kid: Schema.String,
	/** The key, base64url. */
	x: Schema.String,
})
export type PublicKey = typeof PublicKey.Type

/** The backend's ticket keys as a JWK set. A key stays listed for a day after it is replaced. */
export const PublicKeys = Schema.Struct({
	keys: Schema.Array(PublicKey),
})
export type PublicKeys = typeof PublicKeys.Type

/** The backend's ticket keys, a static file a Core and its store read. */
export class TicketKeysApi extends HttpApi.make('ticketKeys').add(
	HttpApiGroup.make('keys', { topLevel: true }).add(
		HttpApiEndpoint.get('ticketKeys', TICKET_KEYS_PATH, { success: PublicKeys }),
	),
) {}
