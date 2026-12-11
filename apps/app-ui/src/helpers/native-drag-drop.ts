import type { DragDropEvent } from '@tauri-apps/api/webview'
import { Effect, Queue, Stream } from 'effect'

import { isNativeWindow } from '../platform/local.ts'
import { platform } from '../platform/os.ts'
import { getCurrentWebviewWindow } from '../platform/window.ts'

export type NativeDragDropEvent =
	| { type: 'enter'; paths: string[]; position: { x: number; y: number } }
	| { type: 'over'; position: { x: number; y: number } }
	| { type: 'drop'; paths: string[]; position: { x: number; y: number } }
	| { type: 'leave' }

/**
 * Native OS file drag & drop on the main window, with positions in CSS pixels, for a
 * Subscription. A tab has no native window, so there it never emits.
 *
 * This must listen as a `WebviewWindow`. Depending on how the main webview is attached, Tauri emits
 * drag events either to `Webview` targets or to `Window` targets, and only a `WebviewWindow`
 * listener matches both.
 *
 * Tauri types the position as physical, but only Windows reports physical pixels. macOS and Linux
 * already report logical pixels, so only Windows is scaled down.
 */
export const listenNativeDragDrop: Stream.Stream<NativeDragDropEvent> = isNativeWindow
	? Stream.callback<NativeDragDropEvent>((queue) =>
			Effect.acquireRelease(
				Effect.promise(() => {
					const scale = platform() === 'windows' ? window.devicePixelRatio || 1 : 1
					return getCurrentWebviewWindow().onDragDropEvent(
						({ payload }: { payload: DragDropEvent }) => {
							if (payload.type === 'leave') {
								Queue.offerUnsafe(queue, { type: 'leave' })
								return
							}
							const position = { x: payload.position.x / scale, y: payload.position.y / scale }
							Queue.offerUnsafe(
								queue,
								payload.type === 'over'
									? { type: 'over', position }
									: { type: payload.type, paths: payload.paths, position },
							)
						},
					)
				}),
				(unlisten) => Effect.sync(unlisten),
			),
		)
	: Stream.never
