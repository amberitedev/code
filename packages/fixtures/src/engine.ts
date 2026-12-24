// The engine's RPCs (`EngineRpcs`) on an App or a Core, an App's own (`DesktopRpcs`), and a Core's
// own (`CoreRpcs`). An App's are its window's sockets, reached the way a dev browser tab reaches
// them; a Core's are its `/rpc`.

import * as NodeFS from 'node:fs'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { CoreFilesApi, TICKET_HEADER } from '@amberite/contracts/core'
import { CoreRpcs } from '@amberite/contracts/core-rpcs'
import { DesktopRpcs } from '@amberite/contracts/desktop'
import { EngineRpcs } from '@amberite/contracts/engine'
import * as NodeStream from 'node:stream'
import { handoffFile } from '@rsfx/platform-tauri/vite'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { FetchHttpClient } from 'effect/http'
import { HttpApiClient } from 'effect/http-api'
import { RpcClient, type RpcClientError, RpcSerialization } from 'effect/rpc'

import { rpc } from './backend.ts'
import { coreUrl, open, restartIfPatched } from './call.ts'
import { type Account, type App, type Core, FixtureError, runtime, state } from './context.ts'

export type Engine = RpcClient.FromGroup<typeof EngineRpcs, RpcClientError.RpcClientError>
type Desktop = RpcClient.FromGroup<typeof DesktopRpcs, RpcClientError.RpcClientError>
export type CoreClient = RpcClient.FromGroup<typeof CoreRpcs, RpcClientError.RpcClientError>

/**
 * Runs `use` with a client of `who`'s engine: an App's as its user, a Core's as its owner. A
 * failure throws with the engine's own message.
 */
export async function engine<A, E>(
	who: App | Core,
	use: (rpc: Engine) => Effect.Effect<A, E>,
): Promise<A> {
	const { name, provide } =
		who.kind === 'app' ? await appProtocol(who) : await coreProtocol(who, false)
	const exit = await Effect.runPromiseExit(
		RpcClient.make(EngineRpcs).pipe(Effect.flatMap(use), Effect.scoped, provide),
	)
	if (exit._tag === 'Success') return exit.value
	throw new FixtureError({
		message: `The engine on ${name} failed: ${Cause.pretty(exit.cause)}`,
	})
}

/** Runs `use` with a client of `app`'s desktop host. A failure throws with the host's message. */
export async function desktop<A, E>(
	app: Pick<App, 'index' | 'name'>,
	use: (rpc: Desktop) => Effect.Effect<A, E>,
): Promise<A> {
	const { page, handoff } = await appHandoff(app)
	// rsfx's `TauriRpcClient.devSocketUrl('app', ...)`: its root pulls in the window's DOM types.
	const url = new URL(`ws://127.0.0.1:${handoff.port}/app`)
	url.searchParams.set('secret', handoff.secret)
	const socket = NodeSocket.layerWebSocket(url.href, { headers: { origin: page.origin } })
	const protocol = RpcClient.layerProtocolSocket().pipe(
		Layer.provide([socket, RpcSerialization.layerJson]),
	)
	const exit = await Effect.runPromiseExit(
		RpcClient.make(DesktopRpcs).pipe(Effect.flatMap(use), Effect.scoped, Effect.provide(protocol)),
	)
	if (exit._tag === 'Success') return exit.value
	throw new FixtureError({
		message: `${app.name}'s App failed: ${Cause.pretty(exit.cause)}`,
	})
}

/**
 * The dev server rsfx runs beside the App takes a page of the App's dev URL, so its sockets open
 * with that origin and the run's secret from the handoff file.
 */
async function appHandoff(app: Pick<App, 'index' | 'name'>) {
	await restartIfPatched(`app:${app.index}`)
	const tabUrl = runtime().apps.find((entry) => entry.index === app.index)?.tabUrl
	if (!tabUrl)
		throw new FixtureError({ message: `${app.name}'s App is not part of the running stack.` })
	const page = new URL(tabUrl)
	const file = handoffFile(page.hostname, Number(page.port))
	try {
		const handoff: { readonly port: number; readonly secret: string } = JSON.parse(
			NodeFS.readFileSync(file, 'utf8'),
		)
		return { page, handoff }
	} catch (cause) {
		throw new FixtureError({
			message: `${app.name}'s App has not handed its dev server to ${file}: ${String(cause)}`,
		})
	}
}

/**
 * The App's `engine` socket on the dev server rsfx runs beside it. That server takes a page of the
 * App's dev URL, so the socket opens with that origin and the run's secret from the handoff file.
 */
async function appProtocol(app: App) {
	const { page, handoff } = await appHandoff(app)
	const url = new URL(`ws://127.0.0.1:${handoff.port}/socket`)
	url.searchParams.set('secret', handoff.secret)
	url.searchParams.set('name', 'engine')
	const socket = NodeSocket.layerWebSocket(url.href, { headers: { origin: page.origin } })
	const protocol = RpcClient.layerProtocolSocket().pipe(
		Layer.provide([socket, RpcSerialization.layerNdjson]),
	)
	return {
		name: `${app.name}'s App`,
		provide: <A, E>(effect: Effect.Effect<A, E, RpcClient.Protocol>) =>
			Effect.provide(effect, protocol),
	}
}

/**
 * Runs `use` with a client of all a Core's RPCs, as its owner. A `dangerous` call proves the owner
 * again with a ticket made for it, as the App does. A failure throws with the Core's own message.
 */
export async function onCore<A, E>(
	who: Core,
	use: (rpc: CoreClient) => Effect.Effect<A, E>,
	options: { readonly dangerous?: boolean } = {},
): Promise<A> {
	const { name, provide } = await coreProtocol(who, options.dangerous ?? false)
	const exit = await Effect.runPromiseExit(
		RpcClient.make(CoreRpcs).pipe(Effect.flatMap(use), Effect.scoped, provide),
	)
	if (exit._tag === 'Success') return exit.value
	throw new FixtureError({ message: `${name} failed: ${Cause.pretty(exit.cause)}` })
}

export type CoreFiles = HttpApiClient.ForApi<typeof CoreFilesApi>

/** Runs `use` with a client of a Core's files (`CoreFilesApi`), as its owner. */
export async function onCoreFiles<A, E>(
	who: Core,
	use: (files: CoreFiles) => Effect.Effect<A, E>,
): Promise<A> {
	const { name, base, fetch } = await coreProtocol(who, false)
	const exit = await Effect.runPromiseExit(
		HttpApiClient.make(CoreFilesApi, { baseUrl: base }).pipe(
			Effect.flatMap(use),
			Effect.provide(FetchHttpClient.layer),
			Effect.provideService(FetchHttpClient.Fetch, fetch),
		),
	)
	if (exit._tag === 'Success') return exit.value
	throw new FixtureError({ message: `${name}'s files failed: ${Cause.pretty(exit.cause)}` })
}

/** The Core's `/rpc`, as its owner. */
async function coreProtocol(core: Core, dangerous: boolean) {
	await restartIfPatched(`core:${core.index}`)
	const account = core.owner
	if (!account)
		throw new FixtureError({ message: `Core ${core.index} has no owner, so it answers nobody.` })
	const headers: Record<string, string> = {
		authorization: `Bearer ${await coreToken(core, account)}`,
	}
	// A dangerous action proves the account again with a ticket made for this one call.
	if (dangerous) headers[TICKET_HEADER] = await ticket(core, account)
	return protocolTo(core, headers, `Core ${core.index} as ${account.name}`)
}

async function ticket(core: Core, account: Account): Promise<string> {
	return (await rpc(account, 'ReachCore', { id: core.id, dialer: null })).ticket
}

async function coreToken(core: Core, account: Account): Promise<string> {
	const key = `${core.index}:${account.name}`
	const known = state.coreTokens.get(key)
	if (known) return known
	const fresh = await ticket(core, account)
	const { provide } = protocolTo(core, {}, `Core ${core.index}`)
	const signedIn = await Effect.runPromise(
		RpcClient.make(CoreRpcs).pipe(
			Effect.flatMap((client) => client.SignIn({ ticket: fresh, deviceName: 'fixture' })),
			Effect.scoped,
			provide,
		),
	)
	state.coreTokens.set(key, signedIn.token)
	return signedIn.token
}

/** RPCs over the Core's `/rpc`, each call sent with `headers`. */
function protocolTo(core: Core, headers: Record<string, string>, name: string) {
	const target = { base: coreUrl(core.index), headers, name }
	// Node's fetch cannot trust a Core's own certificate; `open` can. The body streams through, so a
	// watch delivers each change as it comes.
	const fetch: typeof globalThis.fetch = async (input, init) => {
		const url = input instanceof Request ? input.url : String(input)
		const body = init?.body
		const response = await open(url, {
			method: init?.method ?? 'POST',
			headers: target.headers,
			body:
				body == null
					? undefined
					: typeof body === 'string'
						? body
						: Buffer.from(await new Response(body).arrayBuffer()),
			// A call such as an install answers once it is done.
			idleMs: 30 * 60_000,
		})
		// A watch may stay quiet for minutes; the caller's own timeout bounds it.
		response.setTimeout(0)
		const status = response.statusCode ?? 0
		// A Response refuses a body with these, such as an upload's 204.
		const empty = status === 204 || status === 205 || status === 304
		if (empty) response.resume()
		return new Response(empty ? null : NodeStream.Readable.toWeb(response), { status })
	}
	const protocol = RpcClient.layerProtocolHttp({ url: `${target.base}/rpc` }).pipe(
		Layer.provide([FetchHttpClient.layer, RpcSerialization.layerNdjson]),
	)
	return {
		name: target.name,
		base: target.base,
		fetch,
		provide: <A, E>(effect: Effect.Effect<A, E, RpcClient.Protocol>) =>
			effect.pipe(Effect.provide(protocol), Effect.provideService(FetchHttpClient.Fetch, fetch)),
	}
}
