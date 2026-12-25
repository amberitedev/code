/**
 * A Core's store for shared files. A Core forwards `/store/...`
 * unread, with the caller in `X-Forwarded-For`. Each route takes a bearer ticket for one version,
 * and only a refused ticket counts against the caller's address.
 */
import * as Schema from 'effect/Schema'
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from 'effect/http-api'

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** A SHA-256, 64 lowercase hex characters. */
export const Sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))

/** A version a store holds whole, as its Core reports it. */
export const HeldVersion = Schema.Struct({
	/** The version's hash. */
	root: Sha256,
	/** The bytes of its objects. */
	bytes: Count,
})
export type HeldVersion = typeof HeldVersion.Type

export const ListedObject = Schema.Struct({
	hash: Sha256,
	size: Count,
})
export type ListedObject = typeof ListedObject.Type

/**
 * A version as a store holds it: its encrypted objects, sorted by hash without repeats. The
 * version's hash is the SHA-256 of these hashes' bytes, concatenated, then each one's size as a
 * little-endian u32, in the same order.
 */
export const VersionList = Schema.Struct({
	objects: Schema.Array(ListedObject),
})
export type VersionList = typeof VersionList.Type

/** What a version still lacks on a store. */
export const UploadStatus = Schema.Struct({
	missing: Schema.Array(Sha256),
	/** The version is stored whole, so nothing is left to send. */
	complete: Schema.Boolean,
	/**
	 * The backend knows it is, so members can install the version. The Core adds this on the way
	 * out, once it told the backend: a store knows no backend.
	 */
	confirmed: Schema.optionalKey(Schema.Boolean),
})
export type UploadStatus = typeof UploadStatus.Type

export const PulledVersion = Schema.Struct({
	complete: Schema.Boolean,
})
export type PulledVersion = typeof PulledVersion.Type

export const TicketProblem = Schema.Literals([
	'missing',
	'invalid',
	'wrongKind',
	'wrongCore',
	'expired',
])
export type TicketProblem = typeof TicketProblem.Type

/** The store would not take the ticket. */
export class TicketRefused extends Schema.TaggedError<TicketRefused>()('TicketRefused', {
	problem: TicketProblem,
	message: Schema.String,
}) {}

/** Too many refused tickets from the caller's address, or every download slot is taken. */
export class StoreBusy extends Schema.TaggedError<StoreBusy>()('StoreBusy', {
	message: Schema.String,
}) {}

/** The Core has sent all it may today. */
export class EgressSpent extends Schema.TaggedError<EgressSpent>()('EgressSpent', {}) {
	override get message(): string {
		return 'This Core has sent all it may today.'
	}
}

/** The store does not hold the version, or the object is not in it. */
export class NotHeld extends Schema.TaggedError<NotHeld>()('NotHeld', {
	message: Schema.String,
}) {}

/** A download's `Range` starts past the object's end. */
export class RangeNotSatisfiable extends Schema.TaggedError<RangeNotSatisfiable>()(
	'RangeNotSatisfiable',
	{
		size: Count,
	},
) {
	override get message(): string {
		return `The object has only ${this.size} bytes.`
	}
}

/** What was sent breaks the version's own rules or its ticket's. */
export class InvalidUpload extends Schema.TaggedError<InvalidUpload>()('InvalidUpload', {
	message: Schema.String,
}) {}

/** The store's share of the disk, or the disk, is full. */
export class StoreFull extends Schema.TaggedError<StoreFull>()('StoreFull', {
	message: Schema.String,
}) {}

/** The upload this finishes was abandoned. */
export class UploadAbandoned extends Schema.TaggedError<UploadAbandoned>()('UploadAbandoned', {}) {
	override get message(): string {
		return 'This upload was abandoned. Start it again.'
	}
}

/** The other Core would not give the version. */
export class PullFailed extends Schema.TaggedError<PullFailed>()('PullFailed', {
	message: Schema.String,
}) {}

/** The store failed on its own; its log says why. */
export class StoreFailed extends Schema.TaggedError<StoreFailed>()('StoreFailed', {}) {
	override get message(): string {
		return 'The store failed. Its log says why.'
	}
}

const ticketRefused = TicketRefused.pipe(HttpApiSchema.status(401))
const storeBusy = StoreBusy.pipe(HttpApiSchema.status(429))
const egressSpent = EgressSpent.pipe(HttpApiSchema.status(429))
const notHeld = NotHeld.pipe(HttpApiSchema.status(404))
const rangeNotSatisfiable = RangeNotSatisfiable.pipe(HttpApiSchema.status(416))
const invalidUpload = InvalidUpload.pipe(HttpApiSchema.status(400))
const storeFull = StoreFull.pipe(HttpApiSchema.status(507))
const uploadAbandoned = UploadAbandoned.pipe(HttpApiSchema.status(409))
const pullFailed = PullFailed.pipe(HttpApiSchema.status(502))
const storeFailed = StoreFailed.pipe(HttpApiSchema.status(500))

/** The ticket, and the caller's address as the Core forwards it. */
const TicketHeaders = Schema.Struct({
	authorization: Schema.optionalKey(Schema.String),
	'x-forwarded-for': Schema.optionalKey(Schema.String),
})

const VersionParams = Schema.Struct({ root: Sha256 })

const Store = HttpApiGroup.make('store', { topLevel: true })
	.add(
		/** The version's list, with a fetch ticket. */
		HttpApiEndpoint.get('listVersion', '/store/versions/:root', {
			params: VersionParams,
			headers: TicketHeaders,
			success: VersionList,
			error: [ticketRefused, storeBusy, notHeld, storeFailed],
		}),
	)
	.add(
		/**
		 * A tar of `version.json`, the `VersionList`, then objects named by their hash, with a store
		 * ticket. What arrives is kept even when the upload breaks off, so a retry sends only the rest.
		 */
		HttpApiEndpoint.post('uploadVersion', '/store/versions/:root', {
			params: VersionParams,
			headers: TicketHeaders,
			payload: HttpApiSchema.StreamUint8Array(),
			success: UploadStatus,
			error: [ticketRefused, invalidUpload, storeFull, uploadAbandoned, storeFailed],
		}),
	)
	.add(
		/** Which of these objects the store lacks for the version, with its store ticket. */
		HttpApiEndpoint.post('missingObjects', '/store/versions/:root/have', {
			params: VersionParams,
			headers: TicketHeaders,
			payload: Schema.Struct({ objects: Schema.Array(Sha256) }),
			success: UploadStatus,
			error: [ticketRefused, storeFailed],
		}),
	)
	.add(
		/**
		 * The bytes of one object a `Range` of `bytes=<first>-[<last>]` names, with a fetch ticket,
		 * counted against the Core's daily egress as they go. Effect declares one streamed success
		 * per endpoint, so every download is a range request: `bytes=0-` is the whole object.
		 */
		HttpApiEndpoint.get('getObject', '/store/versions/:root/objects/:object', {
			params: Schema.Struct({ root: Sha256, object: Sha256 }),
			headers: Schema.Struct({
				...TicketHeaders.fields,
				range: Schema.String.check(Schema.isPattern(/^bytes=\d+-\d*$/)),
			}),
			success: HttpApiSchema.WithHeaders(
				HttpApiSchema.StreamUint8Array().pipe(HttpApiSchema.status(206)),
				{
					'content-range': Schema.String,
				},
			),
			error: [ticketRefused, storeBusy, egressSpent, notHeld, rangeNotSatisfiable, storeFailed],
		}),
	)
	.add(
		/** Copy the version from the Core a pull ticket names. */
		HttpApiEndpoint.post('pullVersion', '/store/versions/:root/pull', {
			params: VersionParams,
			headers: TicketHeaders,
			success: PulledVersion,
			error: [ticketRefused, invalidUpload, storeFull, uploadAbandoned, pullFailed, storeFailed],
		}),
	)

export class StoreApi extends HttpApi.make('store').add(Store) {}
