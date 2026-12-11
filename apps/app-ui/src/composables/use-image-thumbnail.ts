import { Local } from '@amberite/client-runtime/local'

/** The App's URL for the image at `path` scaled to fit `size` pixels, or `undefined` without one. */
export const useImageThumbnail = (
	path: string | null | undefined,
	size: number,
	revision?: string | number,
) => Local.useSync((local) => (path ? local.thumbnailUrl(path, size, revision) : undefined))
