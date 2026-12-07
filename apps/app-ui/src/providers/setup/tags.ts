import type { GameVersionTag, LoaderTag } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import type { ApiCallError } from '@amberite/shared/errors'
import { Effect } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { Command, UiAtom } from 'effect/ui'

import { get_game_versions, get_loaders } from '../../helpers/tags.ts'
import { handleError } from '../app-notifications.ts'

export interface Tags {
	readonly gameVersions: ReadonlyArray<GameVersionTag>
	readonly loaders: ReadonlyArray<LoaderTag>
}

export const tagsAtom = Atom.make<Tags>({ gameVersions: [], loaders: [] }).pipe(Atom.keepAlive)

// PORT: packages/effect-ui `Tags` (UB04, `provideTags`/`injectTags`): share this key under its name.
/** `injectTags()`. Empty until `InitializeTags` loads them. */
export const TagsKey = UiAtom.share(tagsAtom, { name: 'Tags' })

/** The old setup's `initialize`: loads both lists, reporting either's failure. The root runs it. */
export class InitializeTags extends Command.Service<InitializeTags>()('app/InitializeTags') {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const local = yield* Local
			const registry = yield* AtomRegistry.AtomRegistry
			const load = <Key extends keyof Tags>(
				key: Key,
				read: Effect.Effect<Tags[Key], ApiCallError, Local>,
			) =>
				read.pipe(
					Effect.map((value) =>
						registry.update(tagsAtom, (current) => ({ ...current, [key]: value })),
					),
					Effect.catch((error) => handleError(registry, error)),
					Effect.provideService(Local, local),
				)
			return () =>
				Effect.all([load('gameVersions', get_game_versions), load('loaders', get_loaders)], {
					concurrency: 'unbounded',
					discard: true,
				})
		}),
	)
}
