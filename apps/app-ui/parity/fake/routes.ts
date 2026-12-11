// Every route the contracts declare, matched from a request's host, method and URL, so the fake
// answers by route and input instead of by raw URL.

import * as app from '@amberite/contracts/app'
import * as backend from '@amberite/contracts/backend'
import * as core from '@amberite/contracts/core'
import * as engine from '@amberite/contracts/engine'
import type { Endpoint } from '@amberite/contracts/protocol'

type Modules = {
	app: typeof app
	backend: typeof backend
	core: typeof core
	engine: typeof engine
}
const MODULES: Modules = { app, backend, core, engine }

/** Who answers a request: the App's local server, a Core (through the App), or the backend. */
export type Host = 'local' | 'core' | 'backend'

const HOSTS: Record<keyof Modules, ReadonlyArray<Host>> = {
	app: ['local'],
	// The engine runs in the App and in every Core.
	engine: ['local', 'core'],
	core: ['core'],
	backend: ['backend'],
}

/** `app.settings.getSettings`: a route's file, group and name. */
export type RouteKey = {
	[F in keyof Modules]: {
		[G in keyof Modules[F] & string]: Modules[F][G] extends Record<string, Endpoint>
			? `${F}.${G}.${keyof Modules[F][G] & string}`
			: never
	}[keyof Modules[F] & string]
}[keyof Modules]

type EndpointOf<K extends RouteKey> =
	K extends `${infer F extends keyof Modules}.${infer G}.${infer N}`
		? G extends keyof Modules[F]
			? N extends keyof Modules[F][G]
				? Modules[F][G][N]
				: never
			: never
		: never

type TypesOf<K extends RouteKey> =
	EndpointOf<K> extends Endpoint<infer P, infer Q, infer B, infer R>
		? { params: P; query: Q; body: B; response: R }
		: never

export type ParamsOf<K extends RouteKey> = TypesOf<K>['params']
export type QueryOf<K extends RouteKey> = TypesOf<K>['query']
export type BodyOf<K extends RouteKey> = TypesOf<K>['body']
export type ResponseOf<K extends RouteKey> = TypesOf<K>['response']

interface Route {
	readonly key: RouteKey
	readonly endpoint: Endpoint
	readonly hosts: ReadonlyArray<Host>
	readonly pattern: RegExp
	readonly names: ReadonlyArray<string>
}

function isEndpoint(value: unknown): value is Endpoint {
	return typeof value === 'object' && value !== null && 'method' in value && 'path' in value
}

function compile(key: string, endpoint: Endpoint, hosts: ReadonlyArray<Host>): Route {
	const names: Array<string> = []
	const source = endpoint.path
		.split(/(\{\*?\w+\})/)
		.map((piece) => {
			const param = /^\{(\*?)(\w+)\}$/.exec(piece)
			if (!param) return piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
			names.push(param[2]!)
			return param[1] ? '(.+)' : '([^/]+)'
		})
		.join('')
	// Every key is built from the contracts' own names, which is what `RouteKey` spells.
	return { key: key as RouteKey, endpoint, hosts, pattern: new RegExp(`^${source}$`), names }
}

const FILES = ['app', 'backend', 'core', 'engine'] as const

/** Fewest params first, so `/instances/many` wins over `/instances/{id}`. */
const ROUTES: ReadonlyArray<Route> = FILES.flatMap((file) =>
	Object.entries(MODULES[file]).flatMap(([group, value]) =>
		typeof value === 'object' && value !== null
			? Object.entries(value)
					.filter((entry): entry is [string, Endpoint] => isEndpoint(entry[1]))
					.map(([name, endpoint]) => compile(`${file}.${group}.${name}`, endpoint, HOSTS[file]))
			: [],
	),
).sort((a, b) => a.names.length - b.names.length)

export interface Matched {
	readonly route: Route
	readonly params: Record<string, string>
	readonly query: Record<string, string>
}

/** The route a request to `host` for `method path?query` is, if the contracts declare one. */
export function match(host: Host, method: string, pathAndQuery: string): Matched | undefined {
	const url = new URL(pathAndQuery, 'http://x')
	for (const route of ROUTES) {
		if (route.endpoint.method !== method || !route.hosts.includes(host)) continue
		const found = route.pattern.exec(url.pathname)
		if (!found) continue
		const params = Object.fromEntries(
			route.names.map((name, i) => [name, decodeURIComponent(found[i + 1]!)]),
		)
		return { route, params, query: Object.fromEntries(url.searchParams) }
	}
	return undefined
}
