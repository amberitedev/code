import type { ApiCallError } from '@amberite/shared/errors'
import { Context, Effect, Layer, Stream } from 'effect'

export interface LocalFile {
	readonly kind: 'local'
	readonly path: string
	readonly name: string
	readonly size: number
}

export interface NativeFileDropEvent {
	readonly type: 'enter' | 'over' | 'drop' | 'leave'
	readonly paths: ReadonlyArray<string>
	readonly position: {
		readonly x: number
		readonly y: number
	}
}

export interface FileDropProvider {
	readonly listenNativeFileDrop: Stream.Stream<NativeFileDropEvent>
	readonly createFilesFromNativePaths: (
		paths: ReadonlyArray<string>,
	) => Effect.Effect<Array<File>, ApiCallError>
	/** Describes dropped paths as local files, for uploads that read them straight from disk. */
	readonly resolveLocalFiles?: (
		paths: ReadonlyArray<string>,
	) => Effect.Effect<Array<LocalFile>, ApiCallError>
}

/** Native window file drop capability (`provideFileDrop` / `injectFileDrop`). */
export class FileDrop extends Context.Service<FileDrop, FileDropProvider>()('ui/FileDrop') {
	static readonly none = Layer.succeed(FileDrop, {
		listenNativeFileDrop: Stream.never,
		createFilesFromNativePaths: () => Effect.succeed([]),
	})
}
