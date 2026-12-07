import type { Server } from '@amberite/contracts/core'
import { ApiCallError } from '@amberite/client-runtime/contract'
import { Cores } from '@amberite/client-runtime/cores'
import { wire } from '@amberite/client-runtime/wire'
import { rememberServerNames, ServersTag } from '@amberite/effect-ui/composables/server-queries'
import { Effect } from 'effect'
import { Atom } from 'effect/reactivity'
import { Query, UiAtom } from 'effect/ui'

export interface ServerList {
	readonly servers: ReadonlyArray<Server>
	readonly offline_cores: ReadonlyArray<string>
}

/**
 * The Cores' server list, which the Servers page and instances read. Each Core's event socket
 * says when it changed, so it is never polled. It never retries: a Core that is down refuses the
 * connection at once, and its socket says when it is back.
 */
export class ListServers extends Query.Service<ListServers>()('servers/ListServers', {
	success: wire<ServerList>(),
	error: ApiCallError,
	staleTime: 'Infinity',
	tags: [ServersTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) => () =>
				cores.servers.pipe(Effect.tap((list) => Effect.sync(() => rememberServerNames(list)))),
		),
	)
}

/** The account's Cores the App watches, and those whose event socket is not open. */
export interface CoreSockets {
	readonly watched: ReadonlyArray<string>
	readonly closed: ReadonlyArray<string>
}

export const coreSocketsAtom = Atom.make<CoreSockets>({ watched: [], closed: [] }).pipe(
	Atom.keepAlive,
)

/** The Cores' socket state as a shared key, kept by the App root's Core watch. */
export const CoreSocketsKey = UiAtom.share(coreSocketsAtom, { name: 'CoreSockets' })

/** Whether every Core is offline: none of the account's Cores has its event socket open. */
export const coreOffline = ({ watched, closed }: CoreSockets) =>
	watched.length > 0 && closed.length === watched.length
