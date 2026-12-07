import type { GameVersionTag, LoaderTag } from '@amberite/contracts/engine'
import { Atom } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

export interface TagsContext {
	readonly gameVersions: ReadonlyArray<GameVersionTag>
	readonly loaders: ReadonlyArray<LoaderTag>
}

export const tagsAtom = Atom.make<TagsContext>({ gameVersions: [], loaders: [] }).pipe(
	Atom.keepAlive,
)

/** Shared game version and loader tags (`provideTags` / `injectTags`). */
export const Tags = UiAtom.share(tagsAtom, { name: 'Tags' })
