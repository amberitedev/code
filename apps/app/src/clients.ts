import { Backend } from '@amberite/client-runtime/backend'
import { connectingCoreSocket, Cores } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { Session } from '@amberite/client-runtime/session'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Reactivity from 'effect/reactivity/Reactivity'
import * as Stream from 'effect/Stream'

/** Who is signed in, as the desktop host keeps it across restarts. */
const signedIn = Stream.unwrap(
	Effect.map(Desktop, (desktop) =>
		desktop.WatchAccounts().pipe(Stream.map(({ signedIn }) => signedIn)),
	),
)

/**
 * The clients every feature shares, which `main.ts` builds once for the App: who is signed in, this machine's
 * engine, the account's Cores, our backend and Modrinth. Features provide only their own Commands
 * and queries on top.
 */
export const Clients = Layer.mergeAll(
	Engine.layer,
	Cores.layer.pipe(Layer.provide(connectingCoreSocket)),
	Layer.unwrap(
		Effect.flatMap(Desktop, (desktop) => desktop.GetAppInfo()).pipe(
			Effect.map(({ version }) => `amberite/app/${version}`),
			// The host's own call fails only when the host is gone, and then nothing reaches Modrinth.
			Effect.orElseSucceed(() => 'amberite/app'),
			Effect.map((userAgent) => Modrinth.layer({ userAgent })),
		),
	),
).pipe(
	// Feeds start again through it when a Core is reached again.
	Layer.provideMerge(Reactivity.layer),
	Layer.provideMerge(Backend.layer(import.meta.env.VITE_ACCOUNT_API_URL ?? '')),
	Layer.provideMerge(Session.follow(signedIn)),
)
