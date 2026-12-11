import { Local } from '@amberite/client-runtime/local'
import { ImageViewerEditor } from '@amberite/effect-ui/providers/image-viewer-editor'
import { Effect, Layer } from 'effect'

import { readFile } from '../../platform/files.ts'

/** Loads a screenshot into the image editor, `setupImageViewerEditorProvider`. */
export const makeImageViewerEditor = Effect.map(Local, (local) => ({
	loadEditorData: (source: { readonly path: string }) =>
		readFile(source.path).pipe(
			Effect.map((bytes) => ({ source: new Blob([bytes], { type: 'image/png' }) })),
			Effect.provideService(Local, local),
		),
}))

export const ImageViewerEditorLive = Layer.effect(ImageViewerEditor, makeImageViewerEditor)
