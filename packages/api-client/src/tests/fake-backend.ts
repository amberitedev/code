/** One RPC as a fake backend receives it. */
export interface ReceivedCall {
	readonly tag: string
	readonly payload: unknown
	readonly headers: Headers
}

/** A failure the fake backend answers with, as the contract's tagged errors encode. */
export class Refusal {
	constructor(
		readonly _tag: string,
		readonly message = '',
	) {}
}

/**
 * The backend's answer to one RPC sent with `init`, the way Effect's RPC client reads it: what
 * `answer` returns succeeds, and a `Refusal` it throws fails the call.
 */
export async function answerRpc(
	init: RequestInit | undefined,
	answer: (call: ReceivedCall) => unknown,
): Promise<Response> {
	const request: { id: string; tag: string; payload: unknown } = JSON.parse(
		await new Response(init?.body).text(),
	)
	const exit = await Promise.resolve()
		.then(() =>
			answer({ tag: request.tag, payload: request.payload, headers: new Headers(init?.headers) }),
		)
		.then(
			(value) => ({ _tag: 'Success', value: value ?? null }),
			(error: unknown) => {
				if (!(error instanceof Refusal)) throw error
				return { _tag: 'Failure', cause: [{ _tag: 'Fail', error: { ...error } }] }
			},
		)
	return Response.json({ _tag: 'Exit', requestId: request.id, exit })
}
