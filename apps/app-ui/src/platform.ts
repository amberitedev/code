import { CoreSocket } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { EngineSocket } from '@amberite/client-runtime/engine'
import { DesktopRpcs } from '@amberite/contracts/desktop'
import { NotSignedIn } from '@amberite/contracts/engine'
import {
	AppEvents,
	AppWindow,
	TauriKeyValueStore,
	TauriPersistence,
	TauriServices,
	TauriSocket,
} from '@rsfx/platform-tauri'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Stream from 'effect/Stream'
import { FetchHttpClient } from 'effect/http'
import { KeyValueStore, Persistence } from 'effect/persistence'
import { RpcTest } from 'effect/rpc'
import { Socket } from 'effect/socket'

/** The desktop host serves this page: in its window, or in a dev tab its dev server opened. */
const hosted = () => '__TAURI_INTERNALS__' in globalThis || globalThis.__RSFX_DEV__ !== undefined

const noSettings = new Error('A plain browser tab has no settings: run the desktop host.')

// Not an open error: the RPC client retries those without telling its calls, so they would hang.
const noEngine = new Socket.SocketError({
	reason: new Socket.SocketReadError({
		cause: new Error('A plain browser tab has no engine: run the desktop host.'),
	}),
})

/**
 * A plain browser tab with no desktop host behind it, for looking at the App with `vp dev` alone:
 * the window stays as it is, no deep link arrives, the App has nothing to wait for before it is
 * ready, HTTP is the page's own `fetch`, caches live in the page, there are no settings, and there
 * is no engine or tunnel to reach a Core through.
 */
const hostless = Layer.mergeAll(
	Layer.succeed(AppWindow.AppWindow)({
		minimize: Effect.void,
		toggleMaximize: Effect.void,
		close: Effect.void,
		show: Effect.void,
		setFocus: Effect.void,
		setTitle: Effect.fn('AppWindow.setTitle')(() => Effect.void),
		setDecorations: Effect.fn('AppWindow.setDecorations')(() => Effect.void),
		state: Effect.succeed({
			label: 'browser',
			maximized: false,
			minimized: false,
			fullscreen: false,
			focused: true,
			visible: true,
		}),
		events: Stream.never,
	}),
	Layer.succeed(AppEvents.AppEvents)({ deepLinks: Stream.empty, openedAgain: Stream.empty }),
	Layer.effect(Desktop, RpcTest.makeClient(DesktopRpcs)).pipe(
		Layer.provide(
			DesktopRpcs.toLayer({
				WatchStartup: () => Stream.make({ _tag: 'Ready' } as const),
				RetryStartup: () => Effect.void,
				GetSharedSettings: () => Effect.die(noSettings),
				SetSharedSettings: () => Effect.die(noSettings),
				WatchSharedSettings: () => Stream.die(noSettings),
				GetClientSettings: () => Effect.die(noSettings),
				SetClientSettings: () => Effect.die(noSettings),
				WatchClientSettings: () => Stream.die(noSettings),
				WatchScreenshots: () => Stream.make([]),
				WatchFriends: () => Stream.make({ userId: null, friends: [], blocked: [] }),
				AddFriend: () => Effect.fail(new NotSignedIn()),
				RemoveFriend: () => Effect.fail(new NotSignedIn()),
				BlockUser: () => Effect.fail(new NotSignedIn()),
				UnblockUser: () => Effect.fail(new NotSignedIn()),
				WatchNotifications: () => Stream.make([]),
				WatchShareRevisions: () => Stream.make(0),
				ReadNotification: () => Effect.fail(new NotSignedIn()),
				DeclineShareInvite: () => Effect.fail(new NotSignedIn()),
			}),
		),
	),
	FetchHttpClient.layer,
	Persistence.layerMemory,
	// PORT: the page's localStorage, until the web App picks where it keeps saved queries.
	KeyValueStore.layerStorage(() => globalThis.localStorage),
	Layer.succeed(CoreSocket)(() =>
		Effect.die(new Error('A plain browser tab cannot reach a Core: run the desktop host.')),
	),
	// The Engine client is built with the App: its reads fail from the start, and each call's write
	// fails at once.
	Layer.succeed(EngineSocket)(
		Effect.succeed(
			Socket.make({
				reader: Effect.fail(noEngine),
				writer: Effect.succeed({
					write: () => Effect.fail(noEngine),
					writeAll: () => Effect.fail(noEngine),
				}),
			}),
		),
	),
)

/**
 * The services the desktop host gives the page, from `@rsfx/platform-tauri`. Caches such as
 * Modrinth's live in the host's Rust, so they outlive the webview and the host's Rust reads them too.
 * Its `KeyValueStore` is the host's app.db, so what a query saves outlives a restart.
 */
export const Platform = Layer.unwrap(
	Effect.sync(() =>
		hosted()
			? Layer.mergeAll(
					Desktop.layer.pipe(Layer.provideMerge(TauriServices.layer.pipe(Layer.orDie))),
					TauriPersistence.layerMemory.pipe(Layer.orDie),
					TauriKeyValueStore.layer.pipe(Layer.orDie),
					Layer.succeed(CoreSocket)((coreId) => TauriSocket.make(`core/${coreId}`)),
					Layer.succeed(EngineSocket)(TauriSocket.make('engine')),
				)
			: hostless,
	),
)
