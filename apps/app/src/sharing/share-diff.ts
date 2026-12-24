import type { SharedInstanceUpdateDiff } from '@amberite/contracts/engine'
import type { ContentDiffItem } from '@amberite/ui/layouts/shared/installation-settings/types'

/** What two versions of a share differ in, as the content diff list shows it. */
export const shareDiffItems = (
	diffs: ReadonlyArray<SharedInstanceUpdateDiff>,
): ReadonlyArray<ContentDiffItem> =>
	diffs.map((diff) => ({
		type: diff.type,
		projectName: diff.projectName ?? undefined,
		fileName: diff.fileName ?? undefined,
		currentVersionName: diff.currentVersionName ?? undefined,
		newVersionName: diff.newVersionName ?? undefined,
		fileCount: diff.configFileCount,
		fileNames: diff.configFileNames,
		disabled: diff.disabled,
		external: diff.type === 'added' && diff.projectId === null && diff.fileName !== null,
	}))
