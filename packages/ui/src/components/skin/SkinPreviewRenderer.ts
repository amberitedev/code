import UnfoldHorizontalIcon from '@modrinth/assets/icons/unfold-horizontal.svg?view'
import ClassicPlayerModel from '@modrinth/assets/models/classic-player.gltf?url'
import SlimPlayerModel from '@modrinth/assets/models/slim-player.gltf?url'
import * as Effect from 'effect/Effect'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import type * as THREE from 'three'

import type {
	SkinEarsLoader,
	SkinPreviewAnimationConfig,
	SkinPreviewTuple,
} from '../../composables/skin-rendering/types.ts'
import { createSkinPreviewAnimation } from '../../composables/skin-rendering/use-skin-preview-animation.ts'
import {
	clickedCanvas,
	initialSkinPreviewControls,
	movedPointer,
	pressedPointer,
	releasedPointer,
	SkinPreviewControls,
} from '../../composables/skin-rendering/use-skin-preview-controls.ts'
import {
	computeSkinPreviewFit,
	createSkinPreviewFitLock,
	resetSkinPreviewFitLock,
	type SkinPreviewFitInputs,
	type SkinPreviewFitResult,
} from '../../composables/skin-rendering/use-skin-preview-fit.ts'
import {
	initialSkinPreviewLoading,
	isPreviewVisible,
	SkinPreviewLoading,
	skinPreviewLoadingSubscriptions,
} from '../../composables/skin-rendering/use-skin-preview-loading.ts'
import { syncDamageFlashShader } from './skin-preview-shader.ts'
import {
	createSkinPreviewScene,
	type SkinPreviewSceneInfo,
	type SkinPreviewSceneInputs,
} from './skin-preview-scene.ts'
import { createSkinPreviewRenderer } from './use-skin-preview-renderer.ts'

const DEFAULT_ANIMATION: SkinPreviewAnimationConfig = {
	baseAnimation: 'idle',
	randomAnimations: ['idle_sub_1', 'idle_sub_2', 'idle_sub_3'],
	randomAnimationInterval: 8000,
	transitionDuration: 0.2,
}

const SceneInfo = Schema.declare(
	(input: unknown): input is SkinPreviewSceneInfo => typeof input === 'object' && input !== null,
)

/** What the render loop draws, computed from the fit and the controls. */
interface EngineInputs {
	readonly scene: SkinPreviewSceneInputs
	readonly rotation: number
	readonly fit: SkinPreviewFitResult
	/** Counts clicks on the canvas; each one plays the click animation. */
	readonly clicks: number
}

const EngineArgs = Schema.declare(
	(input: unknown): input is EngineInputs => typeof input === 'object' && input !== null,
)

/**
 * The canvas's WebGL scene: loads the model and textures, runs the animations and draws every
 * frame from the latest inputs. Reports what the model measures.
 */
const SkinPreviewEngine = Mount.makeStream(
	'SkinPreviewEngine',
	{ args: { inputs: EngineArgs } },
	(canvas: HTMLCanvasElement, first, changes) =>
		Stream.callback<SkinPreviewSceneInfo>((queue) =>
			Effect.gen(function* () {
				let current = first.inputs
				let clicks = current.clicks
				const animation = createSkinPreviewAnimation(DEFAULT_ANIMATION)
				const scene = createSkinPreviewScene({
					initializeAnimations: animation.initializeAnimations,
					cleanupAnimationState: animation.cleanupAnimationState,
					onInfo: (info) => Queue.offerUnsafe(queue, info),
				})
				scene.update(current.scene)
				const renderer = createSkinPreviewRenderer(canvas, () => {
					const { fit, rotation } = current
					const state = animation.getState()
					const [x, y, z] = fit.modelGroupPosition
					const [sx, sy, sz] = fit.modelGroupScale
					return {
						scene: scene.getScene() as THREE.Object3D | null,
						cameraConfig: fit.cameraConfig,
						modelGroupRotation: [0, rotation, state.clickImpulseRotationZ] as SkinPreviewTuple,
						modelGroupPosition: [x + state.clickImpulseOffsetX, y, z] as SkinPreviewTuple,
						modelGroupScale: [
							sx * state.clickImpulseScaleX,
							sy * state.clickImpulseScaleY,
							sz,
						] as SkinPreviewTuple,
						modelOffset: fit.modelOffset,
						spotlightPosition: fit.spotlightPosition,
						spotlightScale: fit.spotlightScale,
						onBeforeRender: () => {
							animation.updateAnimations()
							syncDamageFlashShader(scene.getScene(), animation.getState().damageFlashIntensity)
						},
					}
				})
				yield* Effect.addFinalizer(() =>
					Effect.sync(() => {
						renderer.dispose()
						animation.stopAnimations()
						scene.dispose()
					}),
				)
				yield* Stream.runForEach(changes, (next) =>
					Effect.sync(() => {
						current = next.inputs
						scene.update(current.scene)
						if (current.clicks !== clicks) {
							clicks = current.clicks
							animation.playClickInteraction()
						}
						renderer.renderFrame()
					}),
				).pipe(Effect.forkScoped)
			}),
		),
)

/** Reports the element's size, as the old `ResizeObserver` did, at least 1 by 1. */
const MeasureContainer = Mount.makeStream(
	'MeasureSkinPreviewContainer',
	{ args: {} },
	(element: HTMLElement) =>
		Stream.callback<{ readonly width: number; readonly height: number }>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					const observer = new ResizeObserver(([entry]) => {
						if (!entry) return
						Queue.offerUnsafe(queue, {
							width: Math.max(entry.contentRect.width, 1),
							height: Math.max(entry.contentRect.height, 1),
						})
					})
					observer.observe(element)
					return observer
				}),
				(observer) => Effect.sync(() => observer.disconnect()),
			),
		),
)

/** Reports whether the subtitle's controls wrapped onto a second line. */
const MeasureSubtitle = Mount.makeStream(
	'MeasureSkinPreviewSubtitle',
	{ args: {} },
	(element: HTMLElement) =>
		Stream.callback<boolean>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					const layoutRoot = () => {
						const only = Array.from(element.children).filter(
							(child): child is HTMLElement => child instanceof HTMLElement,
						)
						return only.length === 1 && only[0] ? only[0] : element
					}
					const measure = () => {
						const children = Array.from(layoutRoot().children).filter(
							(child): child is HTMLElement => child instanceof HTMLElement,
						)
						const first = children[0]
						Queue.offerUnsafe(
							queue,
							first !== undefined &&
								children.length >= 2 &&
								children.some(
									(child) =>
										Math.abs(
											child.getBoundingClientRect().top - first.getBoundingClientRect().top,
										) > 1,
								),
						)
					}
					const observer = new ResizeObserver(measure)
					observer.observe(element)
					observer.observe(layoutRoot())
					queueMicrotask(measure)
					return observer
				}),
				(observer) => Effect.sync(() => observer.disconnect()),
			),
		).pipe(Stream.changes),
)

const FitLock = Schema.declare(
	(input: unknown): input is NonNullable<ReturnType<typeof createSkinPreviewFitLock>> =>
		typeof input === 'object' && input !== null,
)

const Message = UiSchema.TaggedEnum({
	Measured: { width: Schema.Number, height: Schema.Number },
	MeasuredSubtitle: { wrapped: Schema.Boolean },
	Loaded: { info: SceneInfo },
	PressedPointer: { x: Schema.Number },
	MovedPointer: { x: Schema.Number },
	ReleasedPointer: {},
	ClickedCanvas: {},
	ShowedLoading: { at: Schema.Number },
	HidLoading: {},
	Ignored: {},
})

export const SkinPreviewRendererEvents = UiSchema.TaggedEnum({
	/** Whether the skin carries Ears mod features, when that changes. */
	EarsFeaturesDetected: { detected: Schema.Boolean },
})

const EMPTY_INFO: SkinPreviewSceneInfo = {
	modelCenter: [0, 1, 0],
	modelSize: [1, 2, 1],
	visibleBounds: { min: [-0.5, 0, -0.5], max: [0.5, 2, 0.5] },
	isModelLoaded: false,
	isTextureLoaded: false,
	hasEarsFeatures: false,
}

/**
 * The 3D skin preview (the old `SkinPreviewRenderer`): the player drawn with WebGL, turned by
 * dragging, with "Drag to rotate" under it, an optional nametag and `subtitle` below. The
 * subtitle and the `nametagBadge` are slots; say so with `hasSubtitle` and `hasNametagBadge`.
 * `earsLoader` finds Ears mod features in the texture.
 */
export const SkinPreviewRenderer = Html.component({
	name: 'SkinPreviewRenderer',
	props: Schema.Struct({
		textureSrc: Schema.String,
		earsTextureSrc: Schema.optional(Schema.String),
		earsLoader: Schema.optional(
			Schema.declare((input: unknown): input is SkinEarsLoader => typeof input === 'function'),
		),
		capeSrc: Schema.optional(Schema.String),
		variant: Schema.optional(Schema.Literals(['SLIM', 'CLASSIC', 'UNKNOWN'])),
		nametag: Schema.optional(Schema.String),
		initialRotation: Schema.optional(Schema.Number),
		earsEnabled: Schema.optional(Schema.Boolean),
		hasSubtitle: Schema.optional(Schema.Boolean),
		hasNametagBadge: Schema.optional(Schema.Boolean),
		/** `modal` frames the model for a dialog's smaller preview. */
		framing: Schema.optional(Schema.Literals(['page', 'modal'])),
	}),
	model: Schema.Struct({
		size: Schema.Struct({ width: Schema.Number, height: Schema.Number }),
		controls: SkinPreviewControls,
		loading: SkinPreviewLoading,
		info: SceneInfo,
		fitLock: Schema.NullOr(FitLock),
		subtitleWrapped: Schema.Boolean,
		clicks: Schema.Number,
	}),
	message: Message,
	events: SkinPreviewRendererEvents,
	slots: ['subtitle', 'nametagBadge'],
}).make({
	init: ($) => ({
		size: { width: 1, height: 1 },
		controls: initialSkinPreviewControls($.props.initialRotation),
		loading: initialSkinPreviewLoading,
		info: EMPTY_INFO,
		fitLock: null,
		subtitleWrapped: false,
		clicks: 0,
	}),
	update: {
		Measured: ($, { width, height }) => {
			const changed = width !== $.model.size.width || height !== $.model.size.height
			const next = { ...$.model, size: { width, height } }
			return $.evolve({
				size: next.size,
				fitLock: changed ? resetSkinPreviewFitLock(fitInputs(next, $.props)) : next.fitLock,
			})
		},
		MeasuredSubtitle: ($, { wrapped }) => $.evolve({ subtitleWrapped: wrapped }),
		Loaded: ($, { info }) => {
			const next = { ...$.model, info }
			const changedModel =
				info.modelCenter !== $.model.info.modelCenter ||
				info.modelSize !== $.model.info.modelSize ||
				info.visibleBounds !== $.model.info.visibleBounds
			const inputs = fitInputs(next, $.props)
			const fitLock = changedModel
				? resetSkinPreviewFitLock(inputs)
				: createSkinPreviewFitLock(inputs, next.fitLock)
			const evolved = $.evolve({ info, fitLock: fitLock ?? createSkinPreviewFitLock(inputs, null) })
			return info.hasEarsFeatures === $.model.info.hasEarsFeatures
				? evolved
				: evolved.emit(
						SkinPreviewRendererEvents.EarsFeaturesDetected({ detected: info.hasEarsFeatures }),
					)
		},
		PressedPointer: ($, { x }) => $.evolve({ controls: pressedPointer($.model.controls, x) }),
		MovedPointer: ($, { x }) => $.evolve({ controls: movedPointer($.model.controls, x) }),
		ReleasedPointer: ($) => $.evolve({ controls: releasedPointer($.model.controls) }),
		ClickedCanvas: ($) => {
			const { controls, clicked } = clickedCanvas($.model.controls)
			return $.evolve({ controls, clicks: clicked ? $.model.clicks + 1 : $.model.clicks })
		},
		ShowedLoading: ($, { at }) => $.evolve({ loading: { showing: true, shownAt: at } }),
		HidLoading: ($) => $.evolve({ loading: { ...$.model.loading, showing: false } }),
		Ignored: ($) => $.model,
	},
	subscriptions: ({ model, props }) => {
		const fit = computeSkinPreviewFit(fitInputs(model, props), model.fitLock)
		const ready = model.info.isModelLoaded && model.info.isTextureLoaded && fit.hasResolvedFit
		return skinPreviewLoadingSubscriptions<typeof Message.Type>(ready, model.loading, {
			shown: (at) => Message.ShowedLoading({ at }),
			hidden: Message.HidLoading(),
		})
	},
	view: (h, model) => {
		const props = h.props
		const inputs = fitInputs(model, props)
		const fit = computeSkinPreviewFit(inputs, model.fitLock)
		const ready = model.info.isModelLoaded && model.info.isTextureLoaded && fit.hasResolvedFit
		const visible = isPreviewVisible(ready, model.loading)
		const showLoading = model.loading.showing
		const slim = props.variant === 'SLIM'
		const engine: EngineInputs = {
			scene: {
				modelSrc: slim ? SlimPlayerModel : ClassicPlayerModel,
				textureSrc: props.textureSrc,
				earsTextureSrc: props.earsTextureSrc,
				earsLoader: props.earsLoader,
				slim,
				capeSrc: props.capeSrc,
				earsEnabled: props.earsEnabled ?? true,
			},
			rotation: model.controls.rotation,
			fit,
			clicks: model.clicks,
		}
		const nametagStyle = {
			top: fit.nametagTop,
			transform: fit.fitEnabled ? 'translate(-50%, calc(-100% - 0.75rem))' : 'translateX(-50%)',
			fontSize: nametagFontSize(props.nametag, model.size.width),
		}
		return h.div
			.class('relative h-full w-full cursor-grab overflow-visible')
			.on('click', Message.ClickedCanvas())
			.onMount(
				MeasureContainer().pipe(
					Mount.map(({ width, height }) => Message.Measured({ width, height })),
				),
			)
			.children(
				h.div
					.class(
						'pointer-events-none absolute left-0 right-0 z-10 flex items-center justify-center',
					)
					.style({ ...fit.previewControlsPositionStyle })
					.children(
						h.span
							.class(
								'flex items-center justify-center gap-1.5 text-base font-medium leading-6 text-primary',
							)
							.children(UnfoldHorizontalIcon(h).class('size-5 shrink-0'), 'Drag to rotate'),
					),
				props.hasSubtitle &&
					h.div
						.class(
							'pointer-events-none absolute left-0 right-0 z-10 flex items-center justify-center',
						)
						.style({ ...fit.subtitlePositionStyle })
						.children(
							h.div
								.class('pointer-events-auto w-full')
								// A control inside takes its own click, so it is no click on the canvas.
								.on('click', Message.Ignored())
								.onMount(
									MeasureSubtitle().pipe(
										Mount.map((wrapped) => Message.MeasuredSubtitle({ wrapped })),
									),
								)
								.children(h.slots.subtitle),
						),
				(props.nametag !== undefined || props.hasNametagBadge) &&
					h.div
						.class('pointer-events-none absolute left-1/2 z-10')
						.style(nametagStyle)
						.children(
							props.hasNametagBadge &&
								h.div
									.class(
										'absolute bottom-[calc(100%+1rem)] left-1/2 flex -translate-x-1/2 items-center justify-center',
									)
									.children(h.slots.nametagBadge),
							props.nametag !== undefined &&
								h.div
									.class('font-minecraft rounded-md px-3 py-1 text-gray skin-preview-nametag')
									.children(props.nametag),
						),
				h.canvas
					.class(
						'block size-full touch-none transition-opacity duration-[350ms] ease-in-out',
						visible ? 'opacity-100' : 'opacity-0',
					)
					.on('pointerdown', ({ x }) => Message.PressedPointer({ x }), { capturePointer: true })
					.on('pointermove', ({ x }) => Message.MovedPointer({ x }))
					.on('pointerup', () => Message.ReleasedPointer())
					.on('pointerleave', () => Message.ReleasedPointer())
					.onMount(
						SkinPreviewEngine({ inputs: engine }).pipe(
							Mount.map((info) => Message.Loaded({ info })),
						),
					),
				showLoading &&
					h.div
						.class('absolute inset-0 flex items-center justify-center')
						.children(h.div.class('text-primary').children('Loading...')),
			)
	},
})

function fitInputs(
	model: {
		readonly size: { readonly width: number; readonly height: number }
		readonly controls: SkinPreviewControls
		readonly info: SkinPreviewSceneInfo
		readonly subtitleWrapped: boolean
	},
	props: {
		readonly nametag?: string | undefined
		readonly hasSubtitle?: boolean | undefined
		readonly framing?: 'page' | 'modal' | undefined
	},
): SkinPreviewFitInputs {
	return {
		containerSize: model.size,
		lockFit: true,
		framing: props.framing ?? 'page',
		fitZoom: 1,
		modelRotation: model.controls.rotation,
		nametag: props.nametag,
		hasSubtitle: props.hasSubtitle ?? false,
		// The old App read the badge slot once at mount, so a badge never moved the model. Matching
		// that keeps the model still when a preview starts.
		hasNametagBadge: false,
		subtitleWrapped: model.subtitleWrapped,
		modelCenter: model.info.modelCenter,
		modelSize: model.info.modelSize,
		visibleBounds: model.info.visibleBounds,
		isModelLoaded: model.info.isModelLoaded,
	}
}

/** The nametag's size: 1.8rem, shrunk to 1.25rem to fit the preview's width, as the old App did. */
function nametagFontSize(text: string | undefined, containerWidth: number) {
	const base = 1.8
	if (text === undefined || containerWidth <= 1) return `${base}rem`
	const context = document.createElement('canvas').getContext('2d')
	if (context === null) return `${base}rem`
	const available = Math.min(containerWidth * 0.9, 400) - 24
	const widthAt = (rem: number) => {
		context.font = `${rem * 16}px bundled-minecraft-font-mrapp, monospace`
		return context.measureText(text).width
	}
	if (widthAt(base) <= available) return `${base}rem`
	if (widthAt(2) <= available) return '2rem'
	let low = 1.25
	let high = 2
	let best = 1.25
	for (let i = 0; i < 8 && high - low >= 0.01; i++) {
		const mid = (low + high) / 2
		if (widthAt(mid) <= available) {
			best = mid
			low = mid
		} else {
			high = mid
		}
	}
	return `${Math.max(best, 1.25)}rem`
}
