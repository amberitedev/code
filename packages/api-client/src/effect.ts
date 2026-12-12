// Amberite's one addition: the client as an Effect service, so pages call Modrinth like any other
// service. Everything else in this package stays as upstream has it.
import * as Context from 'effect/Context'
import * as Data from 'effect/Data'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'

import type { AbstractModrinthClient } from './core/abstract-client'
import { ModrinthApiError } from './core/errors'
import { GenericModrinthClient } from './platform/generic'
import type { ClientConfig } from './types/client'

// The modules' types (`Labrinth.Projects.v3.Project`), so a caller needs no other entry.
export type * from './modules/types'

/** A Modrinth call failed. `status` is the HTTP status, when there was an answer. */
export class ModrinthError extends Data.TaggedError('ModrinthError')<{
	readonly message: string
	readonly status: number | undefined
	readonly cause: unknown
}> {}

const toError = (cause: unknown) =>
	cause instanceof ModrinthApiError
		? new ModrinthError({ message: cause.message, status: cause.statusCode, cause })
		: new ModrinthError({
				message: cause instanceof Error ? cause.message : String(cause),
				status: undefined,
				cause,
			})

/**
 * Modrinth's API client. `call` runs one call of upstream's client as an Effect:
 *
 * ```ts
 * const project = yield* Modrinth.call((client) => client.labrinth.projects_v2.get('sodium'))
 * ```
 */
export class Modrinth extends Context.Service<
	Modrinth,
	{
		readonly client: AbstractModrinthClient
		readonly call: <A>(
			call: (client: AbstractModrinthClient) => Promise<A>,
		) => Effect.Effect<A, ModrinthError>
	}
>()('@modrinth/api-client/Modrinth') {
	/** A client of `config`, upstream's generic one, which works wherever `fetch` does. */
	static readonly layer = (config: ClientConfig = {}) =>
		Layer.sync(Modrinth, () => Modrinth.of(Modrinth.fromClient(new GenericModrinthClient(config))))

	/** Wraps a client someone else made, such as a test's. */
	static readonly fromClient = (client: AbstractModrinthClient) => ({
		client,
		call: <A>(call: (client: AbstractModrinthClient) => Promise<A>) =>
			Effect.tryPromise({ try: () => call(client), catch: toError }),
	})

	/** Runs one call with the client in context. */
	static readonly call = <A>(call: (client: AbstractModrinthClient) => Promise<A>) =>
		Effect.flatMap(Modrinth, (modrinth) => modrinth.call(call))
}
