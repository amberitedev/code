import type { BreadcrumbDefinition } from './context.ts'

/**
 * How the trail changes: the old manager's `reset`, `push` and a crumb's live label. A crumb is
 * known by its slot, which holds one crumb at a time: the old handles' tokens only ever stood for
 * their slot.
 */
export type BreadcrumbChange =
	/** The trail becomes this one crumb. */
	| { readonly _tag: 'Reset'; readonly crumb: BreadcrumbDefinition }
	/**
	 * The crumb takes its slot's place, dropping what was under the old one. A new slot goes under
	 * `parent`'s slot, or at the end without one.
	 */
	| { readonly _tag: 'Pushed'; readonly crumb: BreadcrumbDefinition; readonly parent?: string }
	/** A shown crumb's label, link or visual changed: it stays where it is. */
	| { readonly _tag: 'Updated'; readonly crumb: BreadcrumbDefinition }

/** The next trail. */
export const applyBreadcrumbChange = (
	trail: ReadonlyArray<BreadcrumbDefinition>,
	change: BreadcrumbChange,
): ReadonlyArray<BreadcrumbDefinition> => {
	const { crumb } = change
	const at = trail.findIndex((shown) => shown.slot === crumb.slot)
	switch (change._tag) {
		case 'Reset':
			return [crumb]
		case 'Pushed': {
			if (at !== -1) return [...trail.slice(0, at), crumb]
			const parent =
				change.parent === undefined
					? trail.length - 1
					: trail.findIndex((shown) => shown.slot === change.parent)
			return [...trail.slice(0, parent + 1), crumb]
		}
		case 'Updated':
			return at !== -1 && trail[at]!.id === crumb.id ? trail.with(at, crumb) : trail
	}
}
