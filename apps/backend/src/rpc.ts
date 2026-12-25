import { Paths } from '@amberite/contracts/backend'
import { env } from 'cloudflare:workers'
import * as Cause from 'effect/Cause'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as ErrorReporter from 'effect/ErrorReporter'
import * as Exit from 'effect/Exit'
import { Headers, HttpServerRequest } from 'effect/http'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as References from 'effect/References'
import * as Schema from 'effect/Schema'
import * as Scope from 'effect/Scope'
import { Rpc, RpcMessage, type RpcMiddleware, RpcSerialization } from 'effect/rpc'

import { accountHandlers } from './accounts'
import { MojangKeys } from './accounts/proof'
import { authLayer } from './common/auth'
import { type Attachment, Attachments, type CallAttachments } from './common/attachments'
import { followedBy } from './common/r2'
import { ReportedPath, sentryReporter } from './common/sentry'
import { first, isolateServices, requestContext } from './common/services'
import type { Env } from './common/types'
import { coreHandlers } from './cores'
import { TicketKey } from './cores/tickets'
import { devHandlers } from './dev'
import { Served } from './served'
import { sharingHandlers } from './sharing'
import { socialHandlers } from './social'

// The RPC endpoint. It speaks the protocol of Effect's `RpcServer` with JSON, one call per
// request, but runs a call without that server's queues and fibers, which cost more CPU than most
// calls do. The contract, its codecs, the credential checks and the handlers are Effect's own.

const handlers = Served.toLayer({
	CheckHealth: () => first`SELECT 1 FROM users LIMIT 1`.pipe(Effect.asVoid),
	...accountHandlers,
	...coreHandlers,
	...devHandlers,
	...sharingHandlers,
	...socialHandlers,
})

/** Everything a request may use that outlives it, handlers included, with `env`'s bindings. */
export const isolate = (env: Env) =>
	Layer.mergeAll(handlers, authLayer, ErrorReporter.layer([sentryReporter])).pipe(
		Layer.provideMerge(Layer.merge(TicketKey.layer, MojangKeys.layer)),
		Layer.provideMerge(isolateServices(env)),
		Layer.build,
		Scope.provide(Scope.makeUnsafe()),
		Effect.runSync,
		Context.add(References.TracerEnabled, false),
	)
type Isolate = ReturnType<typeof isolate>

/** Built as the isolate starts, which no request pays for. It must not do I/O or start a timer. */
export const services = isolate(env as Env)

const { codecFor } = RpcSerialization.json

const calls = new Map(
	Array.from(Served.requests.values() as Iterable<Rpc.AnyWithProps>, (rpc) => {
		const decode = Schema.decodeUnknownExit(codecFor(rpc.payloadSchema) as Schema.Codec<unknown>)
		const encode = Schema.encodeUnknownExit(
			codecFor(Rpc.exitSchema(rpc as never)) as Schema.Codec<unknown>,
		)
		// Compiles the codecs as the isolate starts, so no call's first request pays for it. Each
		// input is wrong on purpose: reaching the check compiles it.
		decode(undefined)
		encode(Exit.succeed(undefined))
		encode(Exit.fail(undefined))
		return [rpc._tag, { rpc, decode, encode }]
	}),
)

const decodeMessage = Schema.decodeUnknownOption(
	Schema.TaggedStruct('Request', {
		id: Schema.Union([Schema.String, Schema.Number]),
		tag: Schema.String,
		payload: Schema.optionalKey(Schema.Unknown),
		headers: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
	}),
)
const encodeDefect = Schema.encodeSync(codecFor(Schema.Defect()))

/** What a call that died answers: nothing of what went wrong, which is reported instead. */
const internalError = Exit.die(new Error('An internal error occurred'))

/** An answer's text, and what goes beside it. */
type Answer = { text: string; attachment?: Attachment | undefined }

/**
 * Refuses a request before its handler. With the call's `id` only that call fails; a client
 * takes a bare defect to mean that everything it is waiting for did.
 */
const refused = (message: string, id?: string | number): Answer => {
	const encodedDefect = encodeDefect(new Error(message))
	return {
		text: JSON.stringify([
			id === undefined
				? RpcMessage.ResponseDefectEncoded(encodedDefect)
				: RpcMessage.ResponseExitDieEncoded({ requestId: RpcMessage.RequestId(id), encodedDefect }),
		]),
	}
}

const parse = (text: string): unknown => {
	try {
		return JSON.parse(text)
	} catch {
		return undefined
	}
}

/** Any of the contract's errors. */
type Refusal = { readonly _tag: string; readonly message: string }
/** A credential check, as the calls it guards run it. */
type Guard = (
	effect: Effect.Effect<unknown, Refusal>,
	options: Parameters<RpcMiddleware.RpcMiddleware<never, never, never>>[1],
) => Effect.Effect<unknown, Refusal>

/** Answers the call in `text`, which came with the HTTP headers `http` and maybe an attachment. */
export async function answer(
	context: Isolate,
	text: string,
	http: Iterable<[string, string]>,
	received?: Uint8Array,
) {
	const body = parse(text)
	// Cloudflare's limits (D1 queries, subrequests, CPU) are per request, so calls batched into one
	// would share one call's budget and could pass it together.
	if (Array.isArray(body) && body.length > 1) return refused('A request carries one call')
	const message = Option.getOrUndefined(decodeMessage(Array.isArray(body) ? body[0] : body))
	if (!message) return refused('Not an RPC request')
	const call = calls.get(message.tag)
	if (!call) return refused(`Unknown request tag: ${message.tag}`, message.id)
	const { rpc, decode, encode } = call
	const attachments: CallAttachments = received ? { received } : {}
	const reply = (exit: unknown): Answer => ({
		text: JSON.stringify([{ _tag: 'Exit', exit, requestId: message.id }]),
		attachment: attachments.sent,
	})

	const payload = decode(message.payload)
	if (Exit.isFailure(payload)) return refused(Cause.pretty(payload.cause), message.id)
	const options = {
		rpc,
		payload: payload.value,
		// The call's own headers win over the HTTP request's.
		headers: Headers.setAll(Headers.fromInput(http), message.headers),
		requestId: RpcMessage.RequestId(message.id),
		client: new Rpc.ServerClient(0),
		remoteParentSpan: undefined,
	}
	// The handler and what guards it are in `context` under keys whose types the call erased.
	const run = Effect.suspend(() => {
		const { handler } = Context.getUnsafe(context, rpc as never) as Rpc.Handler<string>
		let effect = handler(payload.value, options) as Effect.Effect<unknown, Refusal>
		for (const key of rpc.middlewares)
			effect = (Context.getUnsafe(context, key as never) as Guard)(effect, options)
		return effect
	})
	return Effect.runPromiseWith(context)(
		Effect.gen(function* () {
			const exit: Exit.Exit<unknown, Refusal> = yield* Effect.exit(run)
			if (Exit.isFailure(exit) && Cause.hasDies(exit.cause))
				return yield* Effect.failCause(exit.cause)
			return reply(yield* Effect.orDie(encode(exit)))
		}).pipe(
			Effect.provideService(Attachments, attachments),
			Effect.catchCause((cause) =>
				// Reported with the call's name, never its payload or headers.
				ErrorReporter.report(cause).pipe(
					Effect.provideService(ReportedPath, `${Paths.rpc}/${rpc._tag}`),
					Effect.andThen(Effect.orDie(encode(internalError))),
					Effect.map(reply),
				),
			),
		),
	)
}

/** One request over 6 MiB is refused unread: no call takes more. */
const MAX_BODY = 6 * 1024 * 1024

/** The request's body, or undefined for one over `MAX_BODY`. */
async function readBody(request: Request) {
	const length = request.headers.get('content-length')
	if (length !== null)
		return Number(length) > MAX_BODY ? undefined : new Uint8Array(await request.arrayBuffer())
	const chunks: Uint8Array[] = []
	let size = 0
	for await (const chunk of request.body ?? []) {
		size += chunk.byteLength
		if (size > MAX_BODY) return undefined
		chunks.push(chunk)
	}
	const body = new Uint8Array(size)
	let at = 0
	for (const chunk of chunks) {
		body.set(chunk, at)
		at += chunk.byteLength
	}
	return body
}

const NEWLINE = 10
const ATTACHED = 'application/octet-stream'

/** Whether a call came with bytes beside it, which only a push does. */
export const isPush = (request: Request) => request.headers.get('content-type') === ATTACHED

const decoder = new TextDecoder()

/** `POST` to `Paths.rpc`. */
export async function answerRpc(
	request: Request,
	waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response> {
	const context = Context.merge(
		services,
		// What an error report reads the method of.
		Context.add(
			requestContext(request, waitUntil),
			HttpServerRequest.HttpServerRequest,
			HttpServerRequest.fromWeb(request),
		),
	)
	const body = await readBody(request)
	if (body === undefined) return new Response(null, { status: 413 })
	// JSON has no raw newline inside it, so the first one ends it.
	const end = isPush(request) ? body.indexOf(NEWLINE) : -1
	const { text, attachment } =
		end === -1
			? await answer(context, decoder.decode(body), request.headers)
			: await answer(
					context,
					decoder.decode(body.subarray(0, end)),
					request.headers,
					body.subarray(end + 1),
				)
	const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' }
	if (!attachment) return new Response(text, { headers })
	const { readable, sent } = followedBy(text, attachment)
	// It fails only when the caller hangs up, which the response already shows.
	waitUntil(sent.catch(() => {}))
	return new Response(readable, { headers: { ...headers, 'content-type': ATTACHED } })
}
