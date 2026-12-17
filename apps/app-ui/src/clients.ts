import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { Session } from '@amberite/client-runtime/session'
import * as Layer from 'effect/Layer'

/**
 * The clients every feature shares, built once by the App's root: who is signed in, this machine's
 * engine, the account's Cores, our backend and Modrinth. Features provide only their own Commands
 * and queries on top.
 */
export const Clients = Layer.mergeAll(
	Engine.layer,
	Cores.layer,
	Backend.layer(import.meta.env.VITE_ACCOUNT_API_URL ?? ''),
	// PORT: the App's version, once the desktop host's contract has it.
	Modrinth.layer({ userAgent: 'amberite/app' }),
).pipe(Layer.provideMerge(Session.layer))
