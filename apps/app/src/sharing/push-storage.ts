import type { ShareStorage } from '@amberite/contracts/backend'
import type { SharedInstancePublishPreview } from '@amberite/contracts/engine'

/**
 * The account's allowance, and whether a push of the files `chosen` goes over it. An estimate, so
 * it warns and never blocks: nothing says what dropping the oldest kept version would free. Null
 * for a share only on the owner's own Cores, which uses none of it.
 */
export const accountStorage = (
	preview: SharedInstancePublishPreview,
	chosen: ReadonlyArray<string>,
	storage: ShareStorage,
): { readonly allowance: number; readonly over: boolean } | null => {
	const share = storage.shares.find((each) => each.id === preview.sharedInstanceId)
	// Not counted, but held by a Core: every Core that holds it is the owner's own.
	if (share !== undefined && !share.counted && share.cores.length > 0) return null
	// Kept versions share the files that stay the same, so a push adds only new and changed ones.
	const changed = new Set(preview.diffs.flatMap((diff) => diff.configFileNames ?? []))
	const added = preview.files
		.filter((file) => chosen.includes(file.path) && (!file.shared || changed.has(file.path)))
		.reduce((total, file) => total + file.size, 0)
	return { allowance: storage.allowance, over: storage.used + added > storage.allowance }
}
