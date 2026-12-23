import type { Api, ApiRequest, Contract } from './contract.ts'
import { MODRINTH_API, type PublicApi } from './public-api.ts'
import { complete, isObject, mismatches, type Schema } from './schema.ts'

/** Answers for the app's Rust commands, by name. They receive the arguments the app sent. */
export type Commands = Readonly<Record<string, (args: never) => unknown>>

export type RouteCall<Body = unknown> = {
	readonly query: URLSearchParams
	/** The JSON body, or `undefined` when there is none. */
	readonly body: Body
	readonly bytes: Uint8Array
	/** The server a Kyros request is for, since every server has its own Kyros address. */
	readonly node: string
}

type Params<Path extends string> = Path extends `${string}:${infer Rest}`
	? Rest extends `${infer Name}/${infer Next}`
		? Record<Name, string> & Params<Next>
		: Record<Rest, string>
	: unknown

export type Route = {
	readonly api: Api
	readonly method: string
	readonly path: string
	readonly answer: (params: never, call: RouteCall<never>) => unknown
}

/** One API answer: `route('GET archon /v1/servers/:server', ({ server }) => …)`. */
export function route<Api_ extends Api, Path extends string, Body = undefined>(
	key: `${string} ${Api_} ${Path}`,
	answer: (params: Params<Path>, call: RouteCall<Body>) => unknown,
): Route {
	const [method = '', api, path = ''] = key.split(' ')
	return { api: api as Api, method, path, answer }
}

/** Skips the check and completion of an answer, for values whose gaps mean something. */
export class Exact {
	readonly value: unknown
	constructor(value: unknown) {
		this.value = value
	}
}

const segments = (path: string) => path.split('/').filter(Boolean)

/** The values of a pattern's `:name` and `*` parts, or nothing when `path` is another path. */
export function matchPath(pattern: string, path: string): Record<string, string> | undefined {
	const expected = segments(pattern)
	const actual = segments(path)
	if (expected.length !== actual.length) return undefined
	const params: Record<string, string> = {}
	for (const [index, part] of expected.entries()) {
		const value = decodeURIComponent(actual[index] ?? '')
		if (part.startsWith(':')) params[part.slice(1)] = value
		else if (part !== '*' && part !== value) return undefined
	}
	return params
}

/** The entry with the most fixed parts, so `/servers/limits` wins over `/servers/:id`. */
export function mostSpecific<Entry extends { readonly path: string }>(
	entries: ReadonlyArray<Entry>,
): Entry | undefined {
	const wildcards = ({ path }: Entry) =>
		segments(path).filter((part) => part === '*' || part.startsWith(':')).length
	return entries.toSorted((left, right) => wildcards(left) - wildcards(right))[0]
}

export type BackendOptions = {
	readonly contract: Contract
	readonly commands: Commands
	readonly routes: ReadonlyArray<Route>
	readonly publicApi: PublicApi
	/** Says what the app asked for that has no answer here, or where an answer looks wrong. */
	readonly report: (message: string) => void
	/** Reports of empty answers that are fine as they are. */
	readonly accepted: ReadonlySet<string>
	/** Whether a request names our made-up account, which the real API must never see. */
	readonly isPrivate: (path: string) => boolean
}

export type Backend = ReturnType<typeof createBackend>

/** Answers everything the app asks for: a handler if there is one, then real data, then nothing. */
export function createBackend(options: BackendOptions) {
	const { contract, commands, routes, publicApi, isPrivate } = options
	const reported = new Set<string>()
	/** Says `message` once, unless it is accepted. `at` is where Modrinth asks, which moves often. */
	const report = (message: string, at?: string) => {
		if (reported.has(message) || options.accepted.has(message)) return
		reported.add(message)
		options.report(at ? `${message} (${at})` : message)
	}
	const unhandled = (name: string, value: unknown, at?: string) =>
		report(`No handler for ${name}, so the app gets ${JSON.stringify(value)}`, at)

	const finish = (name: string, schema: Schema, value: unknown) => {
		if (value instanceof Exact) return value.value
		const { definitions } = contract
		const problems = value === undefined ? [] : mismatches(schema, value, definitions)
		for (const { path, problem } of problems) {
			report(`${name} answers ${path.replace(/\[\d+\]/g, '[]') || 'a value'}: ${problem}`)
		}
		return complete(schema, value, definitions)
	}

	const invoke = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
		const command = contract.commands[name]
		const handler = commands[name]
		const known = command?.args
		const checked = new Proxy(args, {
			get: (target, key) => {
				if (known && typeof key === 'string' && !known.includes(key)) {
					report(`${name} reads ${key}, but the app sends ${known.join(', ') || 'nothing'}`)
				}
				return Reflect.get(target, key)
			},
		})
		const value = await handler?.(checked as never)
		const result = finish(name, command?.result ?? { kind: 'unknown' }, value) ?? null
		if (!handler) unhandled(name, result, command?.at)
		return result
	}

	const request = async (
		api: Api,
		incoming: Request,
		path: string,
		node = '',
	): Promise<Response> => {
		const { method } = incoming
		const query = new URL(incoming.url).searchParams
		const matching = <Entry extends Pick<ApiRequest, 'api' | 'method' | 'path'>>(
			entries: ReadonlyArray<Entry>,
		) =>
			mostSpecific(
				entries.filter(
					(entry) =>
						entry.api === api &&
						entry.method === method &&
						matchPath(entry.path, path) !== undefined,
				),
			)
		const known = matching(contract.requests)
		const handler = matching(routes)
		if (!handler && method === 'GET' && api === 'labrinth' && !isPrivate(path)) {
			const { search } = new URL(incoming.url)
			const response = await publicApi.get(MODRINTH_API + path + search)
			if (response.status !== 401 && response.status !== 403) return response
		}
		const name = `${method} ${api} ${known?.path ?? path}`
		// A file, such as a server's icon, has no empty version, and neither has an unknown route.
		if (!handler && (!known || (method === 'GET' && known.result.kind === 'unknown'))) {
			unhandled(name, 404, known?.at)
			return Response.json({ error: 'not_found', description: name }, { status: 404 })
		}

		const bytes = new Uint8Array(await incoming.arrayBuffer())
		const isJson = incoming.headers.get('content-type')?.includes('json') && bytes.length > 0
		const body: unknown = isJson ? JSON.parse(Buffer.from(bytes).toString()) : undefined
		const value = await handler?.answer(
			matchPath(handler.path, path) as never,
			{ query, body, bytes, node } as RouteCall<never>,
		)
		if (value instanceof Response) return value
		const result = finish(name, known?.result ?? { kind: 'unknown' }, value)
		if (!handler) unhandled(name, result ?? null, known?.at)
		return value === undefined && known?.result.kind === 'null'
			? new Response(null, { status: 204 })
			: Response.json(result)
	}

	/** Checks and completes something we push to the app, such as an app event. */
	const push = (schema: Schema, value: unknown) => {
		const name = isObject(value) ? `Event ${String(value.type ?? value.event)}` : 'Event'
		return finish(name, schema, value)
	}

	return { invoke, request, push }
}
