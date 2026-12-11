import type { ApiCallError } from '@amberite/shared/errors'
import { Context, type Effect } from 'effect'

export interface PickedFile {
	readonly file: File
	readonly path?: string
	readonly previewUrl: string
}

export interface PickedModpackFile extends Omit<PickedFile, 'file'> {
	/** Left out for native imports, which stream the pack from its path. */
	readonly file?: File
}

export interface PickModpackFileOptions {
	/** Set to false when a native path can be streamed directly by the backend. */
	readonly readFile?: boolean
}

export interface FilePickerProvider {
	/** Pick an image file (for icons). */
	readonly pickImage: Effect.Effect<PickedFile | null, ApiCallError>
	/** Pick one or more generic files. */
	readonly pickFiles?: (options?: {
		readonly multiple?: boolean
	}) => Effect.Effect<Array<PickedFile>, ApiCallError>
	/** Pick a .mrpack modpack file. */
	readonly pickModpackFile: (
		options?: PickModpackFileOptions,
	) => Effect.Effect<PickedModpackFile | null, ApiCallError>
}

/** Platform file picker capability (`provideFilePicker` / `injectFilePicker`). */
export class FilePicker extends Context.Service<FilePicker, FilePickerProvider>()(
	'ui/FilePicker',
) {}
