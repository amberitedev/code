import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount } from 'effect/ui'
import type { Html } from 'effect/ui/html'

type Revert = { readonly target: EventTarget; readonly type: string; readonly capture?: boolean }

// Shows `fullUrl` until one of `revertTargets` fires, then puts the original back.
function swapImageSrc(
	img: HTMLImageElement,
	fullUrl: string,
	revertTargets: ReadonlyArray<Revert>,
) {
	const originalSrc = img.src
	if (originalSrc === fullUrl) return

	img.src = fullUrl

	let reverted = false
	const revert = () => {
		if (reverted) return
		reverted = true
		img.src = originalSrc
		for (const { target, type, capture } of revertTargets) {
			target.removeEventListener(type, revert, capture)
		}
	}

	for (const { target, type, capture } of revertTargets) {
		target.addEventListener(type, revert, capture)
	}
}

// The full-size swap for copying and dragging: a context menu or a held left button shows
// `rawSrc` until the pointer or keyboard moves on.
const SwapToRaw = Mount.make(
	'FullImageSwap',
	{ args: { rawSrc: Schema.NullOr(Schema.String) } },
	(img: HTMLImageElement, first, changes) =>
		Effect.gen(function* () {
			let rawSrc = first.rawSrc
			const window = img.ownerDocument.defaultView ?? globalThis.window
			const onContextMenu = () => {
				if (!rawSrc) return
				swapImageSrc(img, rawSrc, [
					{ target: window, type: 'focus' },
					{ target: window, type: 'pointerdown', capture: true },
					{ target: window, type: 'keydown', capture: true },
					{ target: window, type: 'pointermove', capture: true },
					{ target: window, type: 'wheel', capture: true },
					{ target: window, type: 'touchstart', capture: true },
				])
			}
			const onPointerDown = (event: PointerEvent) => {
				if (!rawSrc || event.button !== 0) return
				swapImageSrc(img, rawSrc, [
					{ target: window, type: 'pointerup', capture: true },
					{ target: img, type: 'dragend' },
				])
			}
			img.addEventListener('contextmenu', onContextMenu)
			img.addEventListener('pointerdown', onPointerDown)
			// Follows `rawSrc` until the element goes, which interrupts this and removes the listeners.
			return yield* Stream.runForEach(changes, (next) =>
				Effect.sync(() => (rawSrc = next.rawSrc)),
			).pipe(
				Effect.andThen(Effect.never),
				Effect.ensuring(
					Effect.sync(() => {
						img.removeEventListener('contextmenu', onContextMenu)
						img.removeEventListener('pointerdown', onPointerDown)
					}),
				),
			)
		}),
)

/**
 * An `<img>` of `src` that shows `rawSrc` while the user copies or drags it, so they get the
 * full-size file.
 */
export const FullImage = <M>(
	h: Html.H<M>,
	{ src, rawSrc }: { readonly src?: string | null; readonly rawSrc?: string | null },
) => h.img.attr('src', src ?? undefined).onMount(SwapToRaw({ rawSrc: rawSrc ?? null }))
