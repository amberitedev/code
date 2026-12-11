import type { Icon } from '@amberite/effect-ui/icons/Icon'
import { Atom } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

import { applyBreadcrumbChange, type BreadcrumbChange } from './create-breadcrumb-manager.ts'

export type BreadcrumbVisual =
	| { readonly type: 'icon'; readonly icon: Icon }
	| {
			readonly type: 'image'
			readonly src?: string | null | undefined
			readonly alt?: string | undefined
			readonly circle?: boolean | undefined
			readonly tintBy?: string | null | undefined
	  }

/**
 * One crumb in the title bar, as its page sees it now. A page passes its current values on each
 * render, where the old definition held getters. `to` is an href, from `AppRoute.X.href(...)`.
 */
export interface BreadcrumbDefinition {
	readonly slot: string
	readonly id: string
	readonly label: string
	readonly to?: string | undefined
	readonly visual?: BreadcrumbVisual | undefined
}

const trail = Atom.make<ReadonlyArray<BreadcrumbDefinition>>([]).pipe(Atom.keepAlive)

/**
 * The trail the title bar shows: the old `injectBreadcrumbManager().entries`. Pages write it through
 * `useRootBreadcrumb` and `useBreadcrumb`; `Breadcrumbs.set(change)` applies one change.
 */
export const breadcrumbsAtom = Atom.writable(
	(get) => get(trail),
	(ctx, change: BreadcrumbChange) => ctx.set(trail, applyBreadcrumbChange(ctx.get(trail), change)),
).pipe(Atom.keepAlive)

export const Breadcrumbs = UiAtom.share(breadcrumbsAtom, { name: 'Breadcrumbs' })
