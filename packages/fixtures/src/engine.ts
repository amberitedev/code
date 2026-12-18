// The engine's RPCs (`EngineRpcs`) on an App or a Core, and an App's own (`DesktopRpcs`). An App's
// are its window's sockets, reached the way a dev browser tab reaches them; a Core's are its `/rpc`.

import * as NodeFS from 'node:fs'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { DesktopRpcs } from '@amberite/contracts/desktop'
import { EngineRpcs } from '@amberite/contracts/engine'
import * as NodeStream from 'node:stream'
import { handoffFile } from '@rsfx/platform-tauri/vite'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { FetchHttpClient } from 'effect/http'
import { RpcClient, type RpcClientError, RpcSerialization } from 'effect/rpc'

import { open, reach, restartIfPatched } from './call.ts'
import { type App, type Core, FixtureError, runtime } from './context.ts'

export type Engine = RpcClient.FromGroup<typeof EngineRpcs, RpcClientError.RpcClientError>
type Desktop = RpcClient.FromGroup<typeof DesktopRpcs, RpcClientError.RpcClientError>

/**
 * Runs `use` with a client of `who`'s engine: an App's as its user, a Core's as its owner. A
 * failure throws with the engine's own message.
 */
export async function engine<A, E>(
	who: App | Core,
	use: (rpc: Engine) => Effect.Effect<A, E>,
): Promise<A> {
	const { name, provide } = who.kind === 'app' ? await appProtocol(who) : await coreProtocol(who)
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

/** The Core's `/rpc`, as its owner. */
async function coreProtocol(core: Core) {
	const target = await reach(core, { auth: 'session', dangerous: false })
	// Node's fetch cannot trust a Core's own certificate; `open` can. The body streams through, so a
	// watch delivers each change as it comes.
	const fetch: typeof globalThis.fetch = async (input, init) => {
		const url = input instanceof Request ? input.url : String(input)
		const response = await open(url, {
			method: init?.method ?? 'POST',
			headers: target.headers,
			body: init?.body == null ? undefined : await new Response(init.body).text(),
		})
		// A watch may stay quiet for minutes; the caller's own timeout bounds it.
		response.setTimeout(0)
		return new Response(NodeStream.Readable.toWeb(response), {
			status: response.statusCode ?? 0,
		})
	}
	const protocol = RpcClient.layerProtocolHttp({ url: `${target.base}/rpc` }).pipe(
		Layer.provide([FetchHttpClient.layer, RpcSerialization.layerNdjson]),
	)
	return {
		name: target.name,
		provide: <A, E>(effect: Effect.Effect<A, E, RpcClient.Protocol>) =>
			effect.pipe(Effect.provide(protocol), Effect.provideService(FetchHttpClient.Fetch, fetch)),
	}
}
