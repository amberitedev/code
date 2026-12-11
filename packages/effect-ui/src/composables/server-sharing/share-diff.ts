import type { SharedInstanceUpdateDiff } from '@amberite/contracts/engine'

import type { ContentDiffItem } from '../../layouts/shared/installation-settings/types.ts'

/**
 * A share diff as the content diff list shows it: the App's updates, versions and pushes, and a
 * Core server's push, all give it in `sharing_client::diff`'s shape. File names are URL-encoded
 * because the diff list decodes them.
 */
export function sharedDiffItems(diffs: readonly SharedInstanceUpdateDiff[]): ContentDiffItem[] {
	return diffs.map((diff) => ({
		type: diff.type,
		...(diff.projectName != null ? { projectName: diff.projectName } : {}),
		...(diff.fileName ? { fileName: encodeURIComponent(diff.fileName) } : {}),
		...(diff.currentVersionName != null ? { currentVersionName: diff.currentVersionName } : {}),
		...(diff.newVersionName != null ? { newVersionName: diff.newVersionName } : {}),
		...(diff.configFileCount !== undefined ? { fileCount: diff.configFileCount } : {}),
		...(diff.configFileNames !== undefined ? { fileNames: diff.configFileNames } : {}),
		...(diff.disabled !== undefined ? { disabled: diff.disabled } : {}),
		external: diff.type === 'added' && !diff.projectId && !!diff.fileName,
	}))
}
