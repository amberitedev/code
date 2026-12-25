import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { Mount } from 'effect/ui'

import { createImageEditor, type ImageEditorState } from './image-editor.ts'

const CLICK_ZOOM = 2
export const MAX_VIEW_ZOOM = 5

export const EditorTool = Schema.Literals([
	'select',
	'pen',
	'highlight',
	'eraser',
	'crop',
	'text',
	'arrow',
	'rectangle',
	'ellipse',
	'censor',
])
export const EraserMode = Schema.Literals(['element', 'area'])
export const SaveMode = Schema.Literals(['create_copy', 'replace_edit'])

/** What the viewer draws its bars from: the editor's state, and the stage's own. */
export const StageState = Schema.Struct({
	/** The image is drawn on the canvas. Until then the viewer shows it as an `<img>`. */
	loaded: Schema.Boolean,
	loading: Schema.Boolean,
	tool: EditorTool,
	color: Schema.String,
	strokeWidth: Schema.Number,
	fontSize: Schema.Number,
	eraserMode: EraserMode,
	zoom: Schema.Number,
	fitScale: Schema.Number,
	isFit: Schema.Boolean,
	canUndo: Schema.Boolean,
	canRedo: Schema.Boolean,
	canDelete: Schema.Boolean,
	canZoomOut: Schema.Boolean,
	canZoomIn: Schema.Boolean,
	hasColorProperty: Schema.Boolean,
	propertyValueKind: Schema.NullOr(Schema.Literals(['size', 'width'])),
	showEraserMode: Schema.Boolean,
	showCropControls: Schema.Boolean,
	cropWidth: Schema.Number,
	cropHeight: Schema.Number,
	canResetCrop: Schema.Boolean,
	panning: Schema.Boolean,
	/** Space is held in the editor, so a drag pans. */
	panReady: Schema.Boolean,
})
export type StageState = typeof StageState.Type

export const initialStageState: StageState = {
	loaded: false,
	loading: false,
	tool: 'select',
	color: '#ffffff',
	strokeWidth: 6,
	fontSize: 30,
	eraserMode: 'element',
	zoom: 1,
	fitScale: 1,
	isFit: true,
	canUndo: false,
	canRedo: false,
	canDelete: false,
	canZoomOut: true,
	canZoomIn: true,
	hasColorProperty: false,
	propertyValueKind: null,
	showEraserMode: false,
	showCropControls: false,
	cropWidth: 0,
	cropHeight: 0,
	canResetCrop: false,
	panning: false,
	panReady: false,
}

/** The zoom relative to fitting the image in the window, as the viewer shows it. */
export const viewZoomOf = (state: StageState) =>
	state.zoom / Math.max(state.fitScale, Number.EPSILON)

export const StageAction = Schema.TaggedUnion({
	SetTool: { tool: EditorTool },
	SetColor: { color: Schema.String },
	SetStrokeWidth: { width: Schema.Number },
	SetFontSize: { size: Schema.Number },
	SetEraserMode: { mode: EraserMode },
	BeginPropertyEdit: {},
	CommitPropertyEdit: {},
	DeleteSelection: {},
	ResetCrop: {},
	Undo: {},
	Redo: {},
	Zoom: { zoom: Schema.Number },
	Fit: {},
	ViewZoom: { zoom: Schema.Number },
	ResetView: {},
	Export: { mode: SaveMode },
	Discard: {},
})
export type StageAction = typeof StageAction.Type

export const StageRequest = Schema.Struct({ seq: Schema.Number, action: StageAction })
export type StageRequest = typeof StageRequest.Type

export const StageEvent = Schema.TaggedUnion({
	Changed: { state: StageState },
	/** Requests up to `seq` are done. */
	Handled: { seq: Schema.Number },
	Exported: { mode: SaveMode, png: Schema.Uint8Array },
	Discarded: {},
	Failed: { reason: Schema.String },
	RequestedClose: {},
	RequestedCancel: {},
	Navigated: { offset: Schema.Number },
})
export type StageEvent = typeof StageEvent.Type

const isTypingTarget = (target: EventTarget | null) =>
	target instanceof HTMLInputElement ||
	target instanceof HTMLTextAreaElement ||
	target instanceof HTMLSelectElement ||
	(target instanceof HTMLElement && target.isContentEditable)

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/**
 * The canvas, panning, zoom and keys of the viewer, as Modrinth's Vue editor drew them. `root` holds the
 * `[data-viewport]`, the empty `[data-editor-canvas]` it fills and the `[data-fit-bounds]` box.
 */
const openStage = (root: HTMLElement, emit: (event: StageEvent) => void) => {
	const viewport = root.querySelector<HTMLElement>('[data-viewport]')
	const host = root.querySelector<HTMLElement>('[data-editor-canvas]')
	const fitBounds = root.querySelector<HTMLElement>('[data-fit-bounds]')
	if (!viewport || !host || !fitBounds) throw new Error('The image viewer is missing its parts.')

	const canvasElement = document.createElement('canvas')
	canvasElement.setAttribute('role', 'img')
	host.append(canvasElement)
	const brush = document.createElement('div')
	brush.className =
		'pointer-events-none absolute z-10 hidden -translate-x-1/2 -translate-y-1/2 rounded-full border border-solid shadow-[0_0_0_1px_rgb(0_0_0_/_80%),inset_0_0_0_1px_rgb(255_255_255_/_35%)]'
	const brushFill = document.createElement('div')
	brushFill.className = 'absolute inset-0 rounded-full opacity-[0.15]'
	brush.append(brushFill)
	host.append(brush)

	let editing = false
	let loaded = false
	let spacePressed = false
	let pan:
		| { x: number; y: number; scrollLeft: number; scrollTop: number; moved: boolean }
		| undefined
	let resizeObserver: ResizeObserver | undefined

	const stateOf = (editor: ImageEditorState): StageState => ({
		...editor,
		propertyValueKind: editor.propertyValueKind ?? null,
		loaded,
		panning: pan !== undefined,
		panReady: editing && spacePressed && pan === undefined,
	})
	const editor = createImageEditor((state) => emit({ _tag: 'Changed', state: stateOf(state) }))
	const publish = () => emit({ _tag: 'Changed', state: stateOf(editor.state()) })

	const getViewportSize = () => ({ width: fitBounds.clientWidth, height: fitBounds.clientHeight })

	const centerViewport = () =>
		requestAnimationFrame(() => {
			viewport.scrollLeft = Math.max(0, (viewport.scrollWidth - viewport.clientWidth) / 2)
			viewport.scrollTop = Math.max(0, (viewport.scrollHeight - viewport.clientHeight) / 2)
		})

	const fitEditorToViewport = () => {
		const size = getViewportSize()
		editor.fitToViewport(size.width, size.height)
		if (editor.state().isFit) centerViewport()
	}

	const observeViewport = () => {
		resizeObserver?.disconnect()
		resizeObserver = new ResizeObserver(fitEditorToViewport)
		resizeObserver.observe(viewport)
		resizeObserver.observe(fitBounds)
		fitEditorToViewport()
	}

	const resetView = () => {
		editor.setFit()
		centerViewport()
	}

	const setViewZoom = (nextZoom: number) => {
		if (nextZoom <= 1.001) {
			resetView()
			return
		}
		editor.setZoom(editor.state().fitScale * Math.min(MAX_VIEW_ZOOM, nextZoom))
		centerViewport()
	}

	const viewZoom = () => viewZoomOf(stateOf(editor.state()))

	const hasBrushPointer = () => {
		const { tool, eraserMode } = editor.state()
		return (
			editing &&
			(tool === 'pen' || tool === 'highlight' || (tool === 'eraser' && eraserMode === 'area'))
		)
	}

	const hideBrush = () => brush.classList.add('hidden')

	const updateBrushPointer = (event: PointerEvent) => {
		if (!hasBrushPointer() || pan) {
			hideBrush()
			return
		}
		const { tool, color, strokeWidth, zoom } = editor.state()
		const bounds = host.getBoundingClientRect()
		const size = `${Math.max(2, strokeWidth * zoom)}px`
		Object.assign(brush.style, {
			left: `${event.clientX - bounds.left}px`,
			top: `${event.clientY - bounds.top}px`,
			width: size,
			height: size,
			borderColor: tool === 'eraser' ? '#ffffff' : color,
		})
		brushFill.style.backgroundColor = color
		brushFill.classList.toggle('hidden', tool === 'eraser')
		brush.classList.remove('hidden')
	}

	const pointerDown = (event: PointerEvent) => {
		const target = event.target
		if (!editing && event.button === 0 && target === viewport) {
			emit({ _tag: 'RequestedClose' })
			return
		}
		const isCanvasTarget = target instanceof Element && host.contains(target)
		const isViewPan = !editing && event.button === 0 && isCanvasTarget
		const isEditPan = editing && (event.button === 1 || (event.button === 0 && spacePressed))
		if (!isViewPan && !isEditPan) return
		event.preventDefault()
		event.stopPropagation()
		pan = {
			x: event.clientX,
			y: event.clientY,
			scrollLeft: viewport.scrollLeft,
			scrollTop: viewport.scrollTop,
			moved: false,
		}
		viewport.setPointerCapture(event.pointerId)
		publish()
	}

	const movePan = (event: PointerEvent) => {
		if (!pan) return
		const deltaX = event.clientX - pan.x
		const deltaY = event.clientY - pan.y
		if (Math.abs(deltaX) > 2 || Math.abs(deltaY) > 2) pan.moved = true
		viewport.scrollLeft = pan.scrollLeft - deltaX
		viewport.scrollTop = pan.scrollTop - deltaY
	}

	const stopPan = () => {
		const finished = pan
		pan = undefined
		if (!finished) return
		publish()
		if (editing || finished.moved) return
		if (viewZoom() > 1.001) resetView()
		else setViewZoom(CLICK_ZOOM)
	}

	const cancelPan = () => {
		pan = undefined
		publish()
	}

	const wheel = (event: WheelEvent) => {
		if (!editing) {
			event.preventDefault()
			setViewZoom(viewZoom() * (event.deltaY < 0 ? 1.1 : 1 / 1.1))
			return
		}
		if (!event.ctrlKey && !event.metaKey) return
		event.preventDefault()
		editor.setZoom(editor.state().zoom + (event.deltaY < 0 ? 0.1 : -0.1))
	}

	// A key meant for another dialog, such as a confirmation opened from the viewer, is not ours.
	const forAnotherDialog = (event: KeyboardEvent) => {
		const target = event.target
		const dialog =
			target instanceof Element ? target.closest('[role=dialog],[role=alertdialog]') : null
		return dialog !== null && !dialog.contains(root)
	}

	const keydown = (event: KeyboardEvent) => {
		if (forAnotherDialog(event)) return
		if (!editing) {
			if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
				event.preventDefault()
				emit({ _tag: 'Navigated', offset: event.key === 'ArrowLeft' ? -1 : 1 })
			}
			return
		}
		if (!loaded) return
		if (editor.handleKeyboardShortcut(event)) return
		if (event.code === 'Space' && !editor.isTextEditing() && !isTypingTarget(event.target)) {
			spacePressed = true
			publish()
		}
		if (event.key === 'Escape') {
			event.preventDefault()
			emit({ _tag: 'RequestedCancel' })
		}
	}

	const keyup = (event: KeyboardEvent) => {
		if (event.code !== 'Space' || !spacePressed) return
		spacePressed = false
		publish()
	}

	/** macOS sends Undo and Redo from its Edit menu, and cancelling one keeps it from the page. */
	const fromEditMenu = (run: () => Promise<void>) => (event: Event) => {
		if (!editing || !loaded || editor.isTextEditing() || isTypingTarget(document.activeElement))
			return
		event.preventDefault()
		void run()
	}
	const menuUndo = fromEditMenu(() => editor.undo())
	const menuRedo = fromEditMenu(() => editor.redo())

	viewport.addEventListener('pointerdown', pointerDown, true)
	viewport.addEventListener('pointermove', movePan)
	viewport.addEventListener('pointerup', stopPan)
	viewport.addEventListener('pointercancel', cancelPan)
	viewport.addEventListener('wheel', wheel, { passive: false })
	host.addEventListener('pointerenter', updateBrushPointer)
	host.addEventListener('pointermove', updateBrushPointer)
	host.addEventListener('pointerleave', hideBrush)
	document.addEventListener('keydown', keydown)
	document.addEventListener('keyup', keyup)
	document.addEventListener('edit-menu:undo', menuUndo)
	document.addEventListener('edit-menu:redo', menuRedo)

	return {
		async load(source: Blob, alt: string) {
			loaded = false
			publish()
			canvasElement.setAttribute('aria-label', alt)
			await editor.initialize(canvasElement, { source }, getViewportSize())
			editor.setInteractionEnabled(editing)
			observeViewport()
			await editor.waitForRender()
			loaded = true
			publish()
		},
		setEditing(next: boolean) {
			if (next === editing) return
			editing = next
			spacePressed = false
			pan = undefined
			hideBrush()
			editor.setInteractionEnabled(editing)
			// Leaving the editor after a save keeps what was drawn as the new starting point.
			if (!editing) editor.resetHistory()
			publish()
		},
		async run(action: StageAction) {
			switch (action._tag) {
				case 'SetTool':
					return editor.setTool(action.tool)
				case 'SetColor':
					return editor.updateColor(action.color)
				case 'SetStrokeWidth':
					return editor.updateStrokeWidth(action.width)
				case 'SetFontSize':
					return editor.updateFontSize(action.size)
				case 'SetEraserMode':
					return editor.setEraserMode(action.mode)
				case 'BeginPropertyEdit':
					return editor.beginPropertyEdit()
				case 'CommitPropertyEdit':
					return editor.commitPropertyEdit()
				case 'DeleteSelection':
					editor.deleteSelection()
					return
				case 'ResetCrop':
					return editor.resetCrop()
				case 'Undo':
					return await editor.undo()
				case 'Redo':
					return await editor.redo()
				case 'Zoom':
					return editor.setZoom(action.zoom)
				case 'Fit':
					return editor.setFit()
				case 'ViewZoom':
					return setViewZoom(action.zoom)
				case 'ResetView':
					return resetView()
				case 'Export':
					emit({ _tag: 'Exported', mode: action.mode, png: await editor.exportPng() })
					return
				case 'Discard':
					await editor.discardChanges()
					emit({ _tag: 'Discarded' })
					return
			}
		},
		async dispose() {
			viewport.removeEventListener('pointerdown', pointerDown, true)
			viewport.removeEventListener('pointermove', movePan)
			viewport.removeEventListener('pointerup', stopPan)
			viewport.removeEventListener('pointercancel', cancelPan)
			viewport.removeEventListener('wheel', wheel)
			host.removeEventListener('pointerenter', updateBrushPointer)
			host.removeEventListener('pointermove', updateBrushPointer)
			host.removeEventListener('pointerleave', hideBrush)
			document.removeEventListener('keydown', keydown)
			document.removeEventListener('keyup', keyup)
			document.removeEventListener('edit-menu:undo', menuUndo)
			document.removeEventListener('edit-menu:redo', menuRedo)
			resizeObserver?.disconnect()
			await editor.dispose()
		},
	}
}

const readImage = (fs: FileSystem.FileSystem, path: string) =>
	fs.readFile(path).pipe(
		Effect.map((bytes) => new Blob([new Uint8Array(bytes)], { type: 'image/png' })),
		Effect.mapError((error) => error.message),
	)

const fetchImage = (http: HttpClient.HttpClient, src: string) =>
	http.get(src).pipe(
		Effect.flatMap(HttpClientResponse.filterStatusOk),
		Effect.flatMap((response) => response.arrayBuffer),
		Effect.map((bytes) => new Blob([bytes])),
		Effect.mapError((error) => error.message),
		// Modrinth's CDN refuses a browser request that carries the tracing headers.
		Effect.provideService(HttpClient.TracerPropagationEnabled, false),
	)

/**
 * The viewer's canvas on `[data-viewport]` inside the element. A new `src` or `path` loads that
 * image, from the file at `path` or else from `src`; each request in `requests` runs once, in
 * order, and is reported `Handled`.
 */
export const EditStage = Mount.makeStream(
	'ImageEditorStage',
	{
		args: {
			src: Schema.String,
			path: Schema.optional(Schema.String),
			alt: Schema.String,
			editing: Schema.Boolean,
			requests: Schema.Array(StageRequest),
		},
	},
	(root: HTMLElement, _args, changes) =>
		Stream.callback<StageEvent, never, FileSystem.FileSystem | HttpClient.HttpClient>((queue) =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem
				const http = yield* HttpClient.HttpClient
				const emit = (event: StageEvent) => Queue.offerUnsafe(queue, event)
				const stage = yield* Effect.acquireRelease(
					Effect.sync(() => openStage(root, emit)),
					(opened) => Effect.promise(() => opened.dispose()),
				)
				let shown: { readonly src: string; readonly path?: string | undefined } | undefined
				let handled = -1
				yield* Stream.runForEach(changes, (next) =>
					Effect.gen(function* () {
						stage.setEditing(next.editing)
						if (shown?.src !== next.src || shown.path !== next.path) {
							shown = next
							yield* (
								next.path === undefined ? fetchImage(http, next.src) : readImage(fs, next.path)
							).pipe(
								Effect.flatMap((source) =>
									Effect.tryPromise({ try: () => stage.load(source, next.alt), catch: messageOf }),
								),
								Effect.catch((reason) =>
									Effect.sync(() => {
										emit({ _tag: 'Failed', reason })
										emit({ _tag: 'RequestedClose' })
									}),
								),
							)
						}
						for (const request of next.requests) {
							if (request.seq <= handled) continue
							handled = request.seq
							yield* Effect.tryPromise({
								try: () => stage.run(request.action),
								catch: messageOf,
							}).pipe(Effect.catch((reason) => Effect.sync(() => emit({ _tag: 'Failed', reason }))))
							emit({ _tag: 'Handled', seq: request.seq })
						}
					}),
				).pipe(Effect.forkScoped)
			}),
		),
)
