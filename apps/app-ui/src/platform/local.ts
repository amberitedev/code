import {
	fileUrlAt,
	isNativeWindow as inNativeWindow,
	localBase as readLocalBase,
	thumbnailUrlAt,
} from '@amberite/client-runtime/local'

/**
 * `http://127.0.0.1:<port>/<secret>`: the App's local server. Empty when the page was given none,
 * which `Boot` reports. Calls go through `Local` from `@amberite/client-runtime/local`.
 */
export const localBase = readLocalBase()

export const isNativeWindow = inNativeWindow()

/**
 * The App's URL for a file on this computer, for an `<img>` or `<video>`. A new `revision` makes the
 * page load the file again; the App ignores its value.
 */
export const localFileUrl = (path: string, revision?: string | number) =>
	fileUrlAt(localBase, path, revision)

/** The App's URL for the image at `path`, scaled to fit `size` pixels. */
export const localThumbnailUrl = (path: string, size: number, revision?: string | number) =>
	thumbnailUrlAt(localBase, path, size, revision)
