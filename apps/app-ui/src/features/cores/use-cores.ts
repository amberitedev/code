import type { ListedCore } from '@amberite/contracts/backend'
import { Cores } from '@amberite/client-runtime/cores'
import { retryQuery, wire } from '@amberite/client-runtime/wire'
import { makeQuestion } from '@amberite/effect-ui/providers/question'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Command, Query } from 'effect/ui'

/** The account's Cores. Listing them also starts connecting to each. */
export class ListCores extends Query.Service<ListCores>()('cores/ListCores', {
	success: wire<ReadonlyArray<ListedCore>>(),
	error: ApiCallError,
	staleTime: '30 seconds',
}) {
	static readonly layer = this.toLayer(Effect.map(Cores, (cores) => () => retryQuery()(cores.list)))
}

/**
 * "Add Core", which the App root's modal answers: true once a Core is added, false if the modal
 * is closed. `code` fills in the approval code when an `amberite://approve/<code>` link asked.
 * The modal reads `addCore.Key` and answers with `addCore.answer`.
 */
export const addCore = makeQuestion<{ readonly code: string | null }, boolean>('AddCore', false)

/** Opens "Add Core" from anywhere: `openAddCore` from the old `CoreActions`. */
export class OpenAddCore extends Command.Service<OpenAddCore>()('cores/OpenAddCore', {
	args: { code: Schema.optional(Schema.String) },
	success: Schema.Boolean,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			addCore.asker,
			(ask) =>
				({ code }) =>
					ask({ code: code ?? null }),
		),
	)
}

/**
 * Run before anything that creates a server: true at once when the account has a Core, otherwise
 * it opens "Add Core" and is true only once one is added. Fails when the account's Cores cannot be
 * loaded, so a failed lookup never asks for a Core.
 */
export class EnsureCore extends Command.Service<EnsureCore>()('cores/EnsureCore', {
	success: Schema.Boolean,
	error: ApiCallError,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const ask = yield* addCore.asker
			return () =>
				Effect.flatMap(cores.list, (listed) =>
					listed.length > 0 ? Effect.succeed(true) : ask({ code: null }),
				)
		}),
	)
}
