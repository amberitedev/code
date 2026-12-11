import { Effect } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { UiAtom } from 'effect/ui'

export interface FileDragData {
	readonly name: string
	readonly type: string
	readonly path: string
}

export interface FileDragState {
	readonly data: FileDragData | null
	readonly target: string | null
	readonly active: boolean
}

export interface FileDropResult {
	readonly source: FileDragData
	readonly destination: string
}

const DRAG_THRESHOLD = 5

const IDLE_STATE: FileDragState = { data: null, target: null, active: false }

export const fileDragStateAtom = Atom.make<FileDragState>(IDLE_STATE).pipe(Atom.keepAlive)

/** Shared file-drag state across rows in the files tab: `reads: { drag: FileDragStateKey }`. */
export const FileDragStateKey = UiAtom.share(fileDragStateAtom, { name: 'FileDragState' })

let clickSuppressed = false

export function wasRecentDrag(): boolean {
	return clickSuppressed
}

export function canDropFileOnTarget(source: FileDragData, destination: string): boolean {
	const isSelf = destination === source.path
	const isChild = source.type === 'directory' && destination.startsWith(`${source.path}/`)
	return !isSelf && !isChild
}

function createGhost(name: string): HTMLElement {
	const el = document.createElement('div')
	el.className =
		'fixed z-[99999] flex items-center max-w-[500px] gap-3 rounded-lg bg-bg-raised p-3 shadow-lg pointer-events-none text-contrast font-bold truncate'
	el.textContent = name
	el.style.transform = 'translate(-50%, -100%)'
	document.body.appendChild(el)
	return el
}

function findDropTarget(x: number, y: number): string | null {
	const el = document.elementFromPoint(x, y)
	if (!(el instanceof HTMLElement)) return null
	const row = el.closest<HTMLElement>('[data-file-type="directory"]')
	return row?.dataset.filePath ?? null
}

/**
 * Tracks a pointer drag of a file row until release or cancel. Resolves with the drop target when
 * dropped on a valid directory, or `null` otherwise. Interrupting cleans up the ghost and listeners.
 */
export const runFileDrag = (
	data: FileDragData,
	start: { readonly x: number; readonly y: number },
): Effect.Effect<FileDropResult | null, never, AtomRegistry.AtomRegistry> =>
	Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
		Effect.callback<FileDropResult | null>((resume) => {
			let dragStarted = false
			let dragTarget: string | null = null
			let ghostEl: HTMLElement | null = null
			let cleaned = false

			registry.set(fileDragStateAtom, { data, target: null, active: false })

			const cleanup = () => {
				if (cleaned) return
				cleaned = true
				const wasDrag = dragStarted
				ghostEl?.remove()
				ghostEl = null
				dragStarted = false
				dragTarget = null
				registry.set(fileDragStateAtom, IDLE_STATE)
				document.removeEventListener('pointermove', onPointerMove)
				document.removeEventListener('pointerup', onPointerUp)
				document.removeEventListener('pointercancel', onPointerCancel)
				if (wasDrag) {
					clickSuppressed = true
					requestAnimationFrame(() => {
						clickSuppressed = false
					})
				}
			}

			const onPointerMove = (e: PointerEvent) => {
				if (!dragStarted) {
					const dx = e.clientX - start.x
					const dy = e.clientY - start.y
					if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return
					dragStarted = true
					ghostEl = createGhost(data.name)
					registry.set(fileDragStateAtom, { data, target: dragTarget, active: true })
				}

				if (ghostEl) {
					ghostEl.style.left = `${e.clientX}px`
					ghostEl.style.top = `${e.clientY - 10}px`
				}

				const target = findDropTarget(e.clientX, e.clientY)
				if (target !== dragTarget) {
					dragTarget = target
					registry.set(fileDragStateAtom, { data, target, active: true })
				}
			}

			const onPointerCancel = () => {
				cleanup()
				resume(Effect.succeed(null))
			}

			const onPointerUp = () => {
				const result =
					dragStarted && dragTarget && canDropFileOnTarget(data, dragTarget)
						? { source: data, destination: dragTarget }
						: null
				cleanup()
				resume(Effect.succeed(result))
			}

			document.addEventListener('pointermove', onPointerMove)
			document.addEventListener('pointerup', onPointerUp)
			document.addEventListener('pointercancel', onPointerCancel)

			return Effect.sync(cleanup)
		}),
	)
