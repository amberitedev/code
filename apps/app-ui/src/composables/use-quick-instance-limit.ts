import { Atom } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

const STORAGE_KEY = 'modrinth-quick-instance-count'

export const QUICK_INSTANCE_LIMIT_MAX = 20

/** A whole count under the max, or `null` for no limit. */
export function normalizeLimit(limit: number | null): number | null {
	if (limit === null || !Number.isFinite(limit)) return null
	const rounded = Math.max(0, Math.round(limit))
	return rounded >= QUICK_INSTANCE_LIMIT_MAX ? null : rounded
}

const readStoredLimit = () => {
	const stored = localStorage.getItem(STORAGE_KEY)
	return normalizeLimit(stored === null ? null : Number(stored))
}

export const quickInstanceLimitAtom = Atom.writable(
	readStoredLimit,
	(ctx, limit: number | null) => {
		const normalizedLimit = normalizeLimit(limit)
		ctx.setSelf(normalizedLimit)
		if (normalizedLimit === null) {
			localStorage.removeItem(STORAGE_KEY)
		} else {
			localStorage.setItem(STORAGE_KEY, String(normalizedLimit))
		}
	},
).pipe(Atom.keepAlive)

/**
 * How many instances the quick switcher shows, `null` for all, kept in `localStorage`:
 * `reads: { limit: useQuickInstanceLimit }`, and `useQuickInstanceLimit.set(5)` for `setLimit(5)`.
 */
export const useQuickInstanceLimit = UiAtom.share(quickInstanceLimitAtom, {
	name: 'QuickInstanceLimit',
})
