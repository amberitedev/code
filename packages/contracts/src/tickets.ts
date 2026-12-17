// Tickets: short Ed25519 JWTs the backend signs and a Core verifies with the backend's public keys.

import * as Schema from 'effect/Schema'

/** The `iss` of every ticket the backend signs. */
export const TICKET_ISSUER = 'amberite'

export const TicketKind = Schema.Literals(['session', 'store', 'fetch', 'pull'])
export type TicketKind = typeof TicketKind.Type

export const SessionTicket = Schema.Struct({
	iss: Schema.String,
	kind: TicketKind,
	/** The user id. */
	sub: Schema.String,
	name: Schema.String,
	avatar_url: Schema.NullOr(Schema.String),
	/** The Core it is for. */
	aud: Schema.String,
	/** Unix seconds. */
	iat: Schema.Number,
	/** Unix seconds. */
	exp: Schema.Number,
	/** Random one-time id. The Core records it in the same write that uses the ticket. */
	jti: Schema.String,
})
export type SessionTicket = typeof SessionTicket.Type

export const Audience = Schema.Union([Schema.String, Schema.Array(Schema.String)])
export type Audience = typeof Audience.Type

export const StoreTicket = Schema.Struct({
	iss: Schema.String,
	kind: TicketKind,
	aud: Audience,
	/** The version's hash. */
	root: Schema.String,
	bytes: Schema.Number,
	iat: Schema.Number,
	exp: Schema.Number,
	jti: Schema.String,
})
export type StoreTicket = typeof StoreTicket.Type

export const FetchTicket = Schema.Struct({
	iss: Schema.String,
	kind: TicketKind,
	aud: Audience,
	/** The version's hash. */
	root: Schema.String,
	iat: Schema.Number,
	exp: Schema.Number,
	jti: Schema.String,
})
export type FetchTicket = typeof FetchTicket.Type

/** A Core as a pull ticket names it, in the ticket's own snake_case. */
export const StoreHost = Schema.Struct({
	id: Schema.String,
	/** `https://ip:port` on its own network. */
	address: Schema.String,
	/** `https://ip:port` from the internet, once known. */
	public_address: Schema.NullOr(Schema.String),
	/** SHA-256 of its certificate, lowercase hex. The only certificate a caller accepts there. */
	cert_fingerprint: Schema.String,
})
export type StoreHost = typeof StoreHost.Type

export const PullSource = Schema.Struct({
	core: StoreHost,
	ticket: Schema.String,
})
export type PullSource = typeof PullSource.Type

export const PullTicket = Schema.Struct({
	iss: Schema.String,
	kind: TicketKind,
	aud: Audience,
	/** The version's hash. */
	root: Schema.String,
	source: PullSource,
	iat: Schema.Number,
	exp: Schema.Number,
	jti: Schema.String,
})
export type PullTicket = typeof PullTicket.Type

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

export const PublicKeys = Schema.Struct({
	keys: Schema.Array(PublicKey),
})
export type PublicKeys = typeof PublicKeys.Type
