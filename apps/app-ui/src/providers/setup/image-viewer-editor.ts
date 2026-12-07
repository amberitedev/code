import { Local } from '@amberite/client-runtime/local'
import { Effect } from 'effect'

import { readFile } from '../../platform/files.ts'

/** Loads a screenshot into the image editor, `setupImageViewerEditorProvider`. */
// PORT: provide as packages/effect-ui `ImageViewerEditor` (UB04, `provideImageViewerEditor`) once
// it lands.
export const makeImageViewerEditor = Effect.map(Local, (local) => ({
	loadEditorData: (source: { readonly path: string }) =>
		readFile(source.path).pipe(
			Effect.map((bytes) => ({ source: new Blob([bytes], { type: 'image/png' }) })),
			Effect.provideService(Local, local),
		),
}))
