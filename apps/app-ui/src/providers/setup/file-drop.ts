import { Local } from '@amberite/client-runtime/local'
import { Effect, Stream } from 'effect'

import { listenNativeDragDrop } from '../../helpers/native-drag-drop.ts'
import { statFile } from '../../platform/files.ts'
import { createFileFromPath } from './file-picker.ts'

export interface NativeFileDropEvent {
	readonly type: 'enter' | 'over' | 'drop' | 'leave'
	readonly paths: ReadonlyArray<string>
	readonly position: { readonly x: number; readonly y: number }
}

/**
 * Native drops with their paths on every event: the paths from `enter` ride along on each `over`,
 * and clear after a `drop` or `leave`. A tab has no native drops, so there it never emits.
 */
export const listenNativeFileDrop = Stream.suspend(() => {
	let paths: ReadonlyArray<string> = []
	return Stream.map(listenNativeDragDrop, (event): NativeFileDropEvent => {
		if (event.type === 'leave') {
			paths = []
			return { type: 'leave', paths: [], position: { x: 0, y: 0 } }
		}
		if (event.type !== 'over') paths = event.paths
		const dropped = { type: event.type, paths, position: event.position }
		if (event.type === 'drop') paths = []
		return dropped
	})
})

/** Files dropped on the App's native window, `setupFileDropProvider`. */
// PORT: provide as packages/effect-ui `FileDrop` (UB04, `provideFileDrop`) once it lands, in the
// native window only; a tab's drop zones read the browser's own drop events.
export const makeFileDrop = Effect.map(Local, (local) => {
	const withLocal = Effect.provideService(Local, local)
	return {
		listenNativeFileDrop,
		createFilesFromNativePaths: (paths: ReadonlyArray<string>) =>
			Effect.forEach(paths, (path) => createFileFromPath(path, 'file'), {
				concurrency: 'unbounded',
			}).pipe(withLocal),
		/** Describes dropped paths as local files, for uploads that read them straight from disk. */
		resolveLocalFiles: (paths: ReadonlyArray<string>) =>
			Effect.forEach(
				paths,
				(path) => Effect.map(statFile(path), (stat) => ({ kind: 'local' as const, path, ...stat })),
				{ concurrency: 'unbounded' },
			).pipe(withLocal),
	}
})
