import { Local } from '@amberite/client-runtime/local'
import {
	FilePicker,
	type PickedFile,
	type PickedModpackFile,
} from '@amberite/effect-ui/providers/file-picker'
import type { ApiCallError } from '@amberite/shared/errors'
import { Effect, Layer } from 'effect'

import { open } from '../../platform/dialog.ts'
import { readFile } from '../../platform/files.ts'

export type { PickedFile, PickedModpackFile }

const fileName = (path: string, fallback: string) => path.split(/[\\/]/).pop() || fallback

/** A file on the App's computer, as a browser `File`. */
export const createFileFromPath = (path: string, fallbackName: string, type?: string) =>
	Effect.map(
		readFile(path),
		(bytes) => new File([bytes], fileName(path, fallbackName), type ? { type } : undefined),
	)

/** The App's native file picker, `setupFilePickerProvider`. */
export const makeFilePicker = Effect.map(Local, (local) => {
	const withLocal = Effect.provideService(Local, local)
	return {
		pickFiles: (options?: { readonly multiple?: boolean }) =>
			Effect.flatMap(
				Effect.map(open({ multiple: options?.multiple ?? true }), (picked) =>
					picked === null ? [] : Array.isArray(picked) ? picked : [picked],
				),
				(paths) =>
					Effect.forEach(paths, (path) =>
						Effect.map(createFileFromPath(path, 'file'), (file): PickedFile => ({
							file,
							path,
							previewUrl: local.fileUrl(path),
						})),
					),
			).pipe(withLocal),
		pickImage: Effect.flatMap(
			open({
				multiple: false,
				filters: [{ name: 'Image', extensions: ['png', 'jpeg', 'jpg', 'webp', 'gif'] }],
			}),
			(path) =>
				path
					? Effect.map(createFileFromPath(path, 'icon'), (file): PickedFile | null => ({
							file,
							path,
							previewUrl: local.fileUrl(path),
						}))
					: Effect.succeed(null),
		).pipe(withLocal),
		pickModpackFile: (options?: { readonly readFile?: boolean }) =>
			Effect.flatMap(
				open({ multiple: false, filters: [{ name: 'Modpack', extensions: ['mrpack'] }] }),
				(path): Effect.Effect<PickedModpackFile | null, ApiCallError, Local> => {
					if (!path) return Effect.succeed(null)
					// Instance imports stream from the native path, keeping large packs out of JS memory.
					if (options?.readFile === false) return Effect.succeed({ path, previewUrl: '' })
					return Effect.map(
						createFileFromPath(path, 'modpack.mrpack', 'application/x-modrinth-modpack+zip'),
						(file) => ({ file, path, previewUrl: '' }),
					)
				},
			).pipe(withLocal),
	}
})

export const FilePickerLive = Layer.effect(FilePicker, makeFilePicker)
