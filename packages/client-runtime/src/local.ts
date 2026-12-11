import {
	type Boot as BootInfo,
	boot,
	events,
	type LocalEvent,
	localFiles,
} from '@amberite/contracts/app'
import { Context, Effect, Layer } from 'effect'

import { type ContractClient, fetchWithProgress, makeClient, trimBase } from './contract.ts'
import { EventSocket, type Events, makeEvents } from './events.ts'

declare global {
	interface Window {
		/** The App's init script sets it in the native window only. */
		__AMBERITE_LOCAL__?: string
	}
}

const STORAGE_KEY = 'amberite:local'

/**
 * A tab gets the base in its `#local=` fragment, which is taken off the address bar and kept for
 * reloads in `sessionStorage`.
 */
function readLocalBase(): string | undefined {
	const injected = window.__AMBERITE_LOCAL__
	if (injected) return injected
	const fragment = new URLSearchParams(location.hash.slice(1)).get('local')
	if (fragment) {
		history.replaceState(history.state, '', location.pathname + location.search)
		try {
			sessionStorage.setItem(STORAGE_KEY, fragment)
		} catch {}
		return fragment
	}
	try {
		return sessionStorage.getItem(STORAGE_KEY) || undefined
	} catch {
		return undefined
	}
}

let base: string | undefined

/**
 * The App's local server, `http://127.0.0.1:<port>/<secret>`, read once. Empty when the page was
 * given none. A view builds file URLs from it without `Local`.
 */
export const localBase = (): string => (base ??= readLocalBase() ?? '')

export const isNativeWindow = (): boolean => window.__AMBERITE_LOCAL__ !== undefined

const localUrl = (
	base: string,
	route: string,
	query: Record<string, string>,
	revision?: string | number,
) => {
	if (revision !== undefined) query.revision = String(revision)
	return `${base}${route}?${new URLSearchParams(query)}`
}

/** `LocalShape.fileUrl` on the local server at `base`. */
export const fileUrlAt = (base: string, path: string, revision?: string | number) =>
	localUrl(base, localFiles.getLocalFile.path, { path }, revision)

/** `LocalShape.thumbnailUrl` on the local server at `base`. */
export const thumbnailUrlAt = (
	base: string,
	path: string,
	size: number,
	revision?: string | number,
) => localUrl(base, localFiles.getThumbnail.path, { path, size: String(size) }, revision)

export interface LocalShape extends ContractClient {
	/** `http://127.0.0.1:<port>/<secret>`: the App's local server. Empty when the page was given none. */
	readonly base: string
	/** The App's events, its own and its engine's, on one socket. */
	readonly events: Events<LocalEvent>
	/**
	 * The App's URL for a file on this computer, for an `<img>` or `<video>`. A new `revision` makes
	 * the page load the file again; the App ignores its value.
	 */
	readonly fileUrl: (path: string, revision?: string | number) => string
	/** The App's URL for the image at `path`, scaled to fit `size` pixels. */
	readonly thumbnailUrl: (path: string, size: number, revision?: string | number) => string
}

/** The App's own server on this computer: `app` and `engine` routes, and its event socket. */
export class Local extends Context.Service<Local, LocalShape>()('client-runtime/Local') {
	/** At the base the page was given (see `readLocalBase`). */
	static readonly layer = Layer.effect(
		Local,
		Effect.suspend(() => makeLocal(localBase())),
	)
}

/** The local server at `base`. Its socket closes with the scope. */
export const makeLocal = (base: string) =>
	Effect.gen(function* () {
		const client = makeClient({
			base: Effect.succeed(base),
			headers: () => Effect.succeed({}),
			fetch: fetchWithProgress,
		})
		const socket = new EventSocket<LocalEvent>({
			url: Effect.succeed(trimBase(base) + events.eventSocket.path).pipe(
				Effect.map((url) => url.replace(/^http/, 'ws')),
			),
		})
		yield* Effect.addFinalizer(() => Effect.sync(() => socket.close()))
		return Local.of({
			...client,
			base,
			events: makeEvents(socket),
			fileUrl: (path, revision) => fileUrlAt(base, path, revision),
			thumbnailUrl: (path, size, revision) => thumbnailUrlAt(base, path, size, revision),
		})
	})

/** What the App says about itself at start. Read once, before anything else asks for it. */
export class Boot extends Context.Service<Boot, BootInfo>()('client-runtime/Boot') {
	static readonly layer = Layer.effect(
		Boot,
		Effect.gen(function* () {
			const local = yield* Local
			if (!local.base) {
				return yield* Effect.die(
					new Error(
						"The App's local address is missing. A tab needs the URL the dev runner prints, with #local=",
					),
				)
			}
			return yield* local.call(boot.getBoot)
		}),
	)
}
