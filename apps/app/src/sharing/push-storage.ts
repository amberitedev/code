import type { ShareStorage } from '@amberite/contracts/backend'
import type { SharedInstancePublishPreview } from '@amberite/contracts/engine'
import { MAX_SHARE_BYTES } from '@amberite/contracts/limits'

/** A file is shared when the latest version has it, unless the owner toggled it. */
export const isChecked = (
	file: { readonly path: string; readonly shared: boolean },
	toggled: ReadonlyArray<string>,
) => file.shared !== toggled.includes(file.path)

type PushStorage = {
	/** What the version this push makes holds, against the most one version may. */
	readonly version: { readonly bytes: number; readonly limit: number; readonly over: boolean }
	/**
	 * The account's allowance once pushed: what its other shares use and what this one would. Null
	 * when unknown, or when the share is only on the owner's own Cores, which use none of it.
	 */
	readonly account: {
		readonly others: number
		readonly share: number
		readonly allowance: number
		readonly over: boolean
	} | null
}

/**
 * How near a push comes to the storage limits. An estimate, so it warns and never blocks. The
 * preview gives no size for mods Modrinth does not have, nor the old size of a changed file, and
 * nothing says what dropping the oldest kept version would free.
 */
export const pushStorage = (
	preview: SharedInstancePublishPreview,
	toggled: ReadonlyArray<string>,
	storage: ShareStorage | null,
): PushStorage => {
	const total = (files: SharedInstancePublishPreview['files']) =>
		files.reduce((sum, file) => sum + file.size, 0)
	const files = preview.files.filter((file) => !file.blocked)
	const checked = files.filter((file) => isChecked(file, toggled))
	const share = storage?.shares.find((each) => each.id === preview.sharedInstanceId)
	const latest = share?.versions.find((version) => version.current)?.bytes ?? 0
	const unlisted = Math.max(latest - total(files.filter((file) => file.shared)), 0)
	const bytes = unlisted + total(checked)
	const version = { bytes, limit: MAX_SHARE_BYTES, over: bytes > MAX_SHARE_BYTES }
	// Not counted, but held by a Core: every Core that holds it is the owner's own.
	if (storage === null || (share !== undefined && !share.counted && share.cores.length > 0))
		return { version, account: null }

	// Kept versions share the files that stay the same, so a push adds only new and changed ones.
	const changed = new Set(preview.diffs.flatMap((diff) => diff.configFileNames ?? []))
	const added = total(checked.filter((file) => !file.shared || changed.has(file.path)))
	const used = share?.used ?? 0
	const others = storage.used - used
	return {
		version,
		account: {
			others,
			share: used + added,
			allowance: storage.allowance,
			over: others + used + added > storage.allowance,
		},
	}
}
