import { HostCoreSocket } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { EngineSocket } from '@amberite/client-runtime/engine'
import { DesktopRpcs } from '@amberite/contracts/desktop'
import { NotSignedIn } from '@amberite/contracts/engine'
import {
	AppEvents,
	AppWindow,
	Dialog,
	FileUrls,
	Opener,
	TauriKeyValueStore,
	TauriPersistence,
	TauriServices,
	TauriSocket,
} from '@rsfx/platform-tauri'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as FiberSet from 'effect/FiberSet'
import * as FileSystem from 'effect/FileSystem'
import * as Inspectable from 'effect/Inspectable'
import * as Layer from 'effect/Layer'
import * as Logger from 'effect/Logger'
import * as Stream from 'effect/Stream'
import { FetchHttpClient } from 'effect/http'
import { KeyValueStore, Persistence } from 'effect/persistence'
import { type Rpc, type RpcGroup, RpcSchema, RpcTest } from 'effect/rpc'
import { Socket } from 'effect/socket'

import { ServerUpdates } from './playing/serverUpdates.ts'

/** The desktop host serves this page: in its window, or in a dev tab its dev server opened. */
const hosted = () => '__TAURI_INTERNALS__' in globalThis || globalThis.__RSFX_DEV__ !== undefined

const noHost = new Error('A plain browser tab has no desktop host: run the desktop host.')
const noCore = new Error('A plain browser tab cannot reach a Core: run the desktop host.')

type DesktopHandlers = {
	readonly [Current in RpcGroup.Rpcs<typeof DesktopRpcs> as Current['_tag']]: Rpc.ToHandlerFn<
		Current,
		never
	>
}

/** Every desktop RPC, dying: a call or watch the tab answers below is the exception. */
const withoutHost = Object.fromEntries(
	Array.from(DesktopRpcs.requests.values(), (rpc) => [
		rpc._tag,
		RpcSchema.isStreamSchema(rpc.successSchema)
			? () => Stream.die(noHost)
			: () => Effect.die(noHost),
	]),
	// Built from the group's own list, so it has every tag; TypeScript cannot follow the map.
) as unknown as DesktopHandlers

// Not an open error: the RPC client retries those without telling its calls, so they would hang.
const noEngine = new Socket.SocketError({
	reason: new Socket.SocketReadError({
		cause: new Error('A plain browser tab has no engine: run the desktop host.'),
	}),
})

/**
 * A plain browser tab with no desktop host behind it, for looking at the App with `vp dev` alone:
 * the window stays as it is, no deep link arrives, the App has nothing to wait for before it is
 * ready, HTTP is the page's own `fetch`, caches live in the page, nobody is signed in, the host's
 * other calls fail, and there is no engine or tunnel to reach a Core through.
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
	// No dialogs: every pick is canceled.
	Layer.succeed(Dialog.Dialog)({
		openFile: Effect.fn('Dialog.openFile')(() => Effect.undefined),
		openFiles: Effect.fn('Dialog.openFiles')(() => Effect.succeed([])),
		openDirectory: Effect.fn('Dialog.openDirectory')(() => Effect.undefined),
		save: Effect.fn('Dialog.save')(() => Effect.undefined),
		message: Effect.fn('Dialog.message')(() => Effect.void),
		confirm: Effect.fn('Dialog.confirm')(() => Effect.succeed(false)),
		ask: Effect.fn('Dialog.ask')(() => Effect.succeed(false)),
	}),
	// No files to read or show.
	FileSystem.layerNoop({}),
	Layer.succeed(FileUrls.FileUrls)({ url: () => '' }),
	// Links open in a new tab; there is no desktop for paths.
	Layer.succeed(Opener.Opener)({
		openUrl: Effect.fn('Opener.openUrl')((url: string | URL) =>
			Effect.sync(() => void globalThis.open(String(url), '_blank', 'noopener')),
		),
		openPath: Effect.fn('Opener.openPath')(() => Effect.void),
		revealItemInDir: Effect.fn('Opener.revealItemInDir')(() => Effect.void),
	}),
	Layer.effect(Desktop, RpcTest.makeClient(DesktopRpcs)).pipe(
		Layer.provide(
			DesktopRpcs.toLayer({
				...withoutHost,
				WatchStartup: () => Stream.make({ _tag: 'Ready' } as const),
				// The App's clients ask for this while they build, so dying here leaves the tab blank.
				GetAppInfo: () =>
					Effect.succeed({
						version: '0.0.0',
						platform: navigator.userAgent.includes('Mac')
							? ('macos' as const)
							: navigator.userAgent.includes('Linux')
								? ('linux' as const)
								: ('windows' as const),
						osVersion: '',
						dev: true,
						updatesEnabled: false,
					}),
				RetryStartup: () => Effect.void,
				WatchScreenshots: () => Stream.make([]),
				WatchAccount: () => Stream.make({ _tag: 'SignedOut' } as const),
				RefreshAccount: () => Effect.void,
				WatchFriends: () =>
					Stream.make({ userId: null, friends: [], blocked: [], connection: 'offline' as const }),
				AddFriend: () => Effect.fail(new NotSignedIn()),
				RemoveFriend: () => Effect.fail(new NotSignedIn()),
				BlockUser: () => Effect.fail(new NotSignedIn()),
				UnblockUser: () => Effect.fail(new NotSignedIn()),
				WatchNotifications: () => Stream.make([]),
				ReadNotification: () => Effect.fail(new NotSignedIn()),
				DeclineShareInvite: () => Effect.fail(new NotSignedIn()),
				WatchAccounts: () => Stream.make({ signedIn: null, saved: [] }),
				WatchMinecraftAccounts: () => Stream.make([]),
				WatchAppUpdate: () => Stream.make({ _tag: 'UpToDate' } as const),
				WatchOpenRequests: () => Stream.make([]),
				WatchScreenshotGroups: () => Stream.make([]),
				WatchHiddenInstances: () => Stream.make([]),
				WatchInstanceGroups: () => Stream.make({ groups: [], memberships: {} }),
				GetDefaultLauncherPath: () => Effect.succeed(null),
				WatchRecentWorlds: () => Stream.make([]),
			}),
		),
	),
	FetchHttpClient.layer,
	Persistence.layerMemory,
	// PORT: the page's localStorage, until the web App picks where it keeps saved queries.
	KeyValueStore.layerStorage(() => globalThis.localStorage),
	Layer.succeed(HostCoreSocket)(() => Effect.die(noCore)),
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

const LEVELS = {
	Fatal: 'error',
	Error: 'error',
	Warn: 'warn',
	Info: 'info',
	Debug: 'debug',
	Trace: 'trace',
	All: 'trace',
	None: 'trace',
} as const

/**
 * The page's log lines go to the App's log as well as the console, a second's worth at a time, so
 * a bug report's log has both sides.
 */
const LogToHost = Layer.unwrap(
	Effect.map(Desktop, (desktop) =>
		Logger.layer(
			[
				Logger.batched(
					Logger.make(({ logLevel, message, cause }) => ({
						level: LEVELS[logLevel],
						message: [
							...(Array.isArray(message) ? message : [message]).map((part) =>
								typeof part === 'string' ? part : Inspectable.toStringUnknown(part),
							),
							...(cause.reasons.length > 0 ? [Cause.pretty(cause)] : []),
						].join(' '),
					})),
					{
						window: '1 second',
						flush: (lines) => Effect.ignore(desktop.LogFromWebview({ lines })),
					},
				),
			],
			{ mergeWithExisting: true },
		),
	),
)

/** A link that leaves the page, for the desktop to open in the browser or mail program. */
const externalLink = (target: EventTarget | null) => {
	const anchor = target instanceof Element ? target.closest('a') : null
	if (anchor === null || anchor.href === '') return undefined
	const url = new URL(anchor.href, location.href)
	return ['http:', 'https:', 'mailto:', 'tel:'].includes(url.protocol) &&
		url.origin !== location.origin
		? url.href
		: undefined
}

/** Clicks on external links open them on the desktop, as the old App's link handler did. */
const OpenLinksOnHost = Layer.effectDiscard(
	Effect.gen(function* () {
		const opener = yield* Opener.Opener
		const runFork = yield* FiberSet.makeRuntime()
		const onClick = (event: MouseEvent) => {
			const url = externalLink(event.target)
			if (url === undefined || event.defaultPrevented) return
			event.preventDefault()
			runFork(
				opener
					.openUrl(url)
					.pipe(Effect.catch((error) => Effect.logWarning('Could not open a link', error))),
			)
		}
		yield* Effect.acquireRelease(
			Effect.sync(() => document.addEventListener('click', onClick)),
			() => Effect.sync(() => document.removeEventListener('click', onClick)),
		)
	}),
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
					Layer.mergeAll(LogToHost, OpenLinksOnHost).pipe(
						Layer.provideMerge(
							Desktop.layer.pipe(Layer.provideMerge(TauriServices.layer.pipe(Layer.orDie))),
						),
					),
					TauriPersistence.layerMemory.pipe(Layer.orDie),
					TauriKeyValueStore.layer.pipe(Layer.orDie),
					Layer.succeed(HostCoreSocket)(({ coreId, account }) =>
						TauriSocket.make(`core/${account}/${coreId}`),
					),
					Layer.succeed(EngineSocket)(TauriSocket.make('engine')),
				)
			: hostless,
	),
).pipe(Layer.provideMerge(ServerUpdates.layer))
