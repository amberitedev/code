import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Stream from 'effect/Stream'
import { Mount } from 'effect/ui'

const DRAG_START_PX = 6
const DISMISS_DISTANCE_RATIO = 0.25
const DISMISS_VELOCITY = 0.5
const VELOCITY_WINDOW_MS = 100

/**
 * The old `NewModal`'s sheet drag: on a phone-width window a mobile sheet follows a pull on its
 * `[data-sheet-drag-handle]`, and a far or fast pull down emits `dismissed`. It mounts on the sheet's
 * own handle, since the body has a mount already; the body opts in with `data-sheet-draggable`.
 */
export const SheetDragMount = Mount.makeStream('SheetDrag', { args: {} }, (handle: HTMLElement) =>
	Stream.callback<'dismissed'>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				const body = handle.closest<HTMLElement>('[data-sheet-draggable]')
				if (body === null) return () => {}
				let drag: {
					pointerId: number
					startY: number
					lastY: number
					lastTime: number
					velocity: number
				} | null = null
				let offset: number | null = null
				const end = () => {
					drag = null
					offset = null
					body.style.translate = ''
					body.style.transition = ''
				}
				const down = (event: PointerEvent) => {
					if (
						event.button !== 0 ||
						!body.hasAttribute('data-sheet-draggable') ||
						!matchMedia('(max-width: 640px)').matches ||
						!(event.target instanceof Element) ||
						!event.target.closest('[data-sheet-drag-handle]')
					) {
						return
					}
					drag = {
						pointerId: event.pointerId,
						startY: event.clientY,
						lastY: event.clientY,
						lastTime: event.timeStamp,
						velocity: 0,
					}
				}
				const move = (event: PointerEvent) => {
					if (drag?.pointerId !== event.pointerId) return
					const pulled = Math.max(0, event.clientY - drag.startY)
					if (offset === null) {
						if (pulled < DRAG_START_PX) return
						body.setPointerCapture(event.pointerId)
					}
					const elapsed = event.timeStamp - drag.lastTime
					if (elapsed > 0) drag.velocity = (event.clientY - drag.lastY) / elapsed
					drag.lastY = event.clientY
					drag.lastTime = event.timeStamp
					offset = pulled
					body.style.translate = `0 ${pulled}px`
					body.style.transition = 'none'
				}
				const up = (event: PointerEvent) => {
					if (drag?.pointerId !== event.pointerId) return
					const velocity = event.timeStamp - drag.lastTime > VELOCITY_WINDOW_MS ? 0 : drag.velocity
					const pulled = offset ?? 0
					const height = body.offsetHeight
					end()
					if (pulled > height * DISMISS_DISTANCE_RATIO || velocity > DISMISS_VELOCITY) {
						Queue.offerUnsafe(queue, 'dismissed')
					}
				}
				const cancel = (event: PointerEvent) => {
					if (drag?.pointerId === event.pointerId) end()
				}
				body.addEventListener('pointerdown', down)
				body.addEventListener('pointermove', move)
				body.addEventListener('pointerup', up)
				body.addEventListener('pointercancel', cancel)
				return () => {
					body.removeEventListener('pointerdown', down)
					body.removeEventListener('pointermove', move)
					body.removeEventListener('pointerup', up)
					body.removeEventListener('pointercancel', cancel)
				}
			}),
			(release) => Effect.sync(release),
		),
	),
)
