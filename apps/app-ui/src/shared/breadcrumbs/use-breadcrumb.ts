import { Effect, Stream } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { Subscription } from 'effect/ui'

import { type BreadcrumbDefinition, breadcrumbsAtom } from './context.ts'
import type { BreadcrumbChange } from './create-breadcrumb-manager.ts'

const write = (change: BreadcrumbChange) =>
	Stream.fromEffectDrain(
		Effect.map(AtomRegistry.AtomRegistry, (registry) => registry.set(breadcrumbsAtom, change)),
	)

// An icon is a function, so it can't key a Subscription; a page never swaps one.
const visualKey = ({ visual }: BreadcrumbDefinition) =>
	visual?.type === 'image'
		? [
				visual.type,
				visual.src ?? null,
				visual.alt ?? null,
				visual.circle ?? null,
				visual.tintBy ?? null,
			]
		: [visual?.type ?? null]

/**
 * A page's crumb, from its `subscriptions`. It takes its place in the trail when the page mounts
 * and again when its `id` changes. A new label, link or visual shows where it is.
 */
const breadcrumb = (crumb: BreadcrumbDefinition, place: BreadcrumbChange) => [
	Subscription.make(`breadcrumb:${crumb.slot}`, crumb.id, () => write(place)),
	Subscription.make(
		`breadcrumb-shown:${crumb.slot}`,
		[crumb.id, crumb.label, crumb.to ?? null, ...visualKey(crumb)],
		() => write({ _tag: 'Updated', crumb }),
	),
]

/** Starts the trail over at this crumb: `subscriptions: () => useRootBreadcrumb({...})`. */
export const useRootBreadcrumb = (crumb: BreadcrumbDefinition) =>
	breadcrumb(crumb, { _tag: 'Reset', crumb })

/**
 * Adds this crumb under `parent`'s slot, or at the end. The old `provideBreadcrumbParent` is the
 * parent's slot, which the child page names.
 */
export const useBreadcrumb = (
	crumb: BreadcrumbDefinition,
	{ parent }: { readonly parent?: string } = {},
) =>
	breadcrumb(
		crumb,
		parent === undefined ? { _tag: 'Pushed', crumb } : { _tag: 'Pushed', crumb, parent },
	)

/**
 * The ID of the hosting server in the trail, if the user navigated here from a server panel:
 * `useBreadcrumbServerId()` over `h.reads.breadcrumbs`.
 */
export const breadcrumbServerId = (trail: ReadonlyArray<BreadcrumbDefinition>): string | null => {
	const id = trail.find((crumb) => crumb.slot === 'server')?.id
	return (id?.startsWith('server:') && id.slice('server:'.length)) || null
}
