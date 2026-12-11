import type { ApiCallError } from '@amberite/shared/errors'
import { Context, type Effect } from 'effect'

import type {
	ImageViewerEditorData,
	ImageViewerEditorSource,
} from '../components/image-viewer-editor/types.ts'

export interface ImageViewerEditorContext {
	readonly loadEditorData: (
		source: ImageViewerEditorSource,
	) => Effect.Effect<ImageViewerEditorData, ApiCallError>
	readonly onShow?: () => void
	readonly onHide?: () => void
}

/** Loads image bytes into the image editor (`provideImageViewerEditor` / `injectImageViewerEditor`). */
export class ImageViewerEditor extends Context.Service<
	ImageViewerEditor,
	ImageViewerEditorContext
>()('ui/ImageViewerEditor') {}
