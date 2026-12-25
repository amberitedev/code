// @effect-diagnostics-next-line nodeBuiltinImport:off -- only Node's tests and scripts load this
import * as NodeCrypto from 'node:crypto'

import { BackendRpcs, Paths, type VersionContent } from '@amberite/contracts/backend'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import { FetchHttpClient } from 'effect/http'
import { Rpc, RpcClient, type RpcClientError, type RpcGroup, RpcSerialization } from 'effect/rpc'
import * as Schema from 'effect/Schema'

// The client the API tests call the backend with: the contract's own, over the real endpoint.

export { Cause, Effect, Exit, Paths }
export { MAX_PROOFS } from '@amberite/contracts/limits'

type Rpcs = RpcGroup.Rpcs<typeof BackendRpcs>
export type Client = RpcClient.RpcClient<Rpcs, RpcClientError.RpcClientError>

const protocol = (url: string, batch: boolean) =>
	RpcClient.layerProtocolHttp({
		url,
		...(batch ? { batch: { window: 1 } } : {}),
	}).pipe(Layer.provide([RpcSerialization.layerJson, FetchHttpClient.layer]))

/**
 * Runs `program` with a client of the backend `fetch` reaches at `url`. With `batch`, calls made
 * within a millisecond of each other go in one request, as a batching client sends them.
 */
export const withClient = <A, E>(
	fetch: typeof globalThis.fetch,
	program: (client: Client) => Effect.Effect<A, E>,
	{ batch = false, url = 'http://localhost/rpc' } = {},
) =>
	Effect.runPromiseExit(
		Effect.flatMap(RpcClient.make(BackendRpcs), program).pipe(
			Effect.scoped,
			Effect.provide(protocol(url, batch)),
			Effect.provideService(FetchHttpClient.Fetch, fetch),
		),
	)

type Payload<Tag extends Rpcs['_tag']> = Parameters<Client[Tag]>[0]
type Success<Tag extends Rpcs['_tag']> = Effect.Success<ReturnType<Client[Tag]>>

type CallOptions = {
	token?: string
	headers?: Record<string, string>
	/** Bytes to send beside the call. */
	attachment?: Uint8Array
}

const { codecFor } = RpcSerialization.json
const NEWLINE = 10
const ATTACHED = 'application/octet-stream'

/**
 * Makes the call `tag` to the backend at `url`, one request, sent with `token` as its bearer and
 * any other `headers`. Resolves with the answer and the bytes beside it. Rejects with the contract
 * error (`{ _tag, message }`) or the defect.
 */
export const exchanger =
	(fetch: typeof globalThis.fetch, url = 'http://localhost/rpc') =>
	async <Tag extends Rpcs['_tag']>(
		tag: Tag,
		payload: Payload<Tag>,
		{ token, headers = {}, attachment }: CallOptions = {},
	): Promise<{ value: Success<Tag>; attachment: Uint8Array | null }> => {
		const rpc = BackendRpcs.requests.get(tag) as unknown as Rpc.AnyWithProps
		const encode = Schema.encodeUnknownSync(
			codecFor(rpc.payloadSchema) as Schema.Codec<unknown, unknown>,
		)
		const decode = Schema.decodeUnknownSync(
			codecFor(Rpc.exitSchema(rpc as never)) as Schema.Codec<
				Exit.Exit<Success<Tag>, unknown>,
				unknown
			>,
		)
		const call = JSON.stringify([
			{
				_tag: 'Request',
				id: '0',
				tag,
				payload: encode(payload),
				headers: Object.entries({
					...(token ? { authorization: `Bearer ${token}` } : {}),
					...headers,
				}),
			},
		])
		const response = await fetch(url, {
			method: 'POST',
			headers: { 'content-type': attachment ? ATTACHED : 'application/json' },
			body: attachment ? Buffer.concat([Buffer.from(`${call}\n`), attachment]) : call,
		})
		const body = new Uint8Array(await response.arrayBuffer())
		const end =
			response.headers.get('content-type') === ATTACHED ? body.indexOf(NEWLINE) : body.length
		const [answer] = JSON.parse(new TextDecoder().decode(body.subarray(0, end)))
		if (answer._tag !== 'Exit') throw new Error(JSON.stringify(answer))
		const exit = decode(answer.exit)
		if (Exit.isFailure(exit)) throw Cause.squash(exit.cause)
		return { value: exit.value, attachment: end < body.length ? body.subarray(end + 1) : null }
	}

/** {@link exchanger} for calls without bytes beside them: resolves with the answer alone. */
export const caller = (...backend: Parameters<typeof exchanger>) => {
	const exchange = exchanger(...backend)
	return async <Tag extends Rpcs['_tag']>(
		tag: Tag,
		payload: Payload<Tag>,
		options?: CallOptions,
	): Promise<Success<Tag>> => (await exchange(tag, payload, options)).value
}

const sha256 = (bytes: Uint8Array) => NodeCrypto.createHash('sha256').update(bytes).digest('hex')
const randomHex = (bytes: number) => NodeCrypto.randomBytes(bytes).toString('hex')

/** What the pushed versions hold unless a test says otherwise. */
export const content: VersionContent = {
	modrinthIds: ['AABBCCDD'],
	modpackId: null,
	removedFiles: [],
	gameVersion: '1.21.1',
	loader: 'fabric',
	loaderVersion: '0.16.9',
}

/** A file as the App's push describes it, with `size` plain bytes behind a random object name. */
export const file = (fileName: string, fileType: string, size: number) => ({
	fileName,
	fileType,
	fileSize: size,
	sha1: randomHex(20),
	sha256: randomHex(32),
	object: randomHex(32),
	objectSize: size + 16 * Math.max(1, Math.ceil(size / 1_048_576)),
	...(fileType === 'config' ? { key: randomHex(32) } : {}),
})
type PushedFile = ReturnType<typeof file>

/** The distinct objects of `files`, as `[hash, size]` sorted by hash. */
const objectsOf = (files: readonly PushedFile[]) =>
	[...new Map(files.map((entry) => [entry.object, entry.objectSize]))].sort(([a], [b]) =>
		a < b ? -1 : 1,
	)

/** The distinct objects of `files` as a push lists them: every hash, then every size. */
function listOf(files: readonly PushedFile[]) {
	const objects = objectsOf(files)
	const sizes = Buffer.alloc(objects.length * 4)
	for (const [index, [, size]] of objects.entries()) sizes.writeUInt32LE(size, index * 4)
	return Buffer.concat([...objects.map(([object]) => Buffer.from(object, 'hex')), sizes])
}

/** A version's hash: the hash of its list. */
export const rootOf = (files: readonly PushedFile[]) => sha256(listOf(files))

export const bytesOf = (files: readonly PushedFile[]) =>
	objectsOf(files).reduce((sum, [, size]) => sum + size, 0)

/** A push of `files`: what the call says of them, and the bytes beside it. */
export function versionOf(files: readonly PushedFile[], overrides: Partial<VersionContent> = {}) {
	const objects = objectsOf(files)
	const pushed = { ...content, ...overrides }
	const preview = Buffer.from(
		JSON.stringify({
			content: pushed,
			files: files.map(({ fileName, fileType }) => ({ fileName, fileType })),
		}),
	)
	const versionHash = rootOf(files)
	return {
		payload: {
			versionHash,
			objects: objects.length,
			preview: preview.length,
			gameVersion: pushed.gameVersion,
			loader: pushed.loader,
		},
		attachment: Buffer.concat([
			listOf(files),
			preview,
			Buffer.from(JSON.stringify({ content: pushed, versionHash, externalFiles: files })),
		]),
	}
}
