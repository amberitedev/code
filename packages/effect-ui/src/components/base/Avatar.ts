import './Avatar.css'

import { Effect, Queue, Schema, Stream } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Mount, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { useDebugLogger } from '../../composables/debug-logger.ts'
import { CachedIcon, cachedIconArgs, cachedIconState } from '../../composables/use-cached-icon.ts'

const scoped = 'data-v-64cf055d'
const debug = useDebugLogger('Avatar')

const DETECTION_TIMEOUT_MS = 2000
const CORNER_SAMPLE_SIZE = 8
const MAX_KNOWN_CORNERS = 1000

const LEGACY_PRESETS: Record<string, string> = {
	xxs: '1.25rem',
	xs: '2.5rem',
	sm: '3rem',
	md: '6rem',
	lg: '9rem',
}

// Corner detection result per loaded image URL, shared by every Avatar. Reading pixels through a
// canvas is slow and the answer for a URL does not change, so each one is only decoded once.
const knownTransparentCorners = new Map<string, boolean>()

function rememberTransparentCorners(source: string, transparent: boolean) {
	const oldest = knownTransparentCorners.keys().next()
	if (knownTransparentCorners.size >= MAX_KNOWN_CORNERS && !oldest.done) {
		knownTransparentCorners.delete(oldest.value)
	}
	knownTransparentCorners.set(source, transparent)
}

function canReadImagePixels(source: string): boolean {
	try {
		const url = new URL(source, window.location.href)
		return url.protocol === 'data:' || url.origin === window.location.origin
	} catch {
		return false
	}
}

function detectTransparentCorners(image: HTMLImageElement): boolean | null {
	if (image.naturalWidth < CORNER_SAMPLE_SIZE || image.naturalHeight < CORNER_SAMPLE_SIZE) {
		return false
	}
	const canvas = document.createElement('canvas')
	canvas.width = CORNER_SAMPLE_SIZE * 2
	canvas.height = CORNER_SAMPLE_SIZE * 2
	const context = canvas.getContext('2d', { willReadFrequently: true })
	if (!context) return false
	const right = image.naturalWidth - CORNER_SAMPLE_SIZE
	const bottom = image.naturalHeight - CORNER_SAMPLE_SIZE
	const s = CORNER_SAMPLE_SIZE
	try {
		context.drawImage(image, 0, 0, s, s, 0, 0, s, s)
		context.drawImage(image, right, 0, s, s, s, 0, s, s)
		context.drawImage(image, 0, bottom, s, s, 0, s, s, s)
		context.drawImage(image, right, bottom, s, s, s, s, s, s)
		const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
		for (let alpha = 3; alpha < pixels.length; alpha += 4) {
			if (pixels[alpha] !== 0) return false
		}
		return true
	} catch {
		return null
	}
}

// Shows `fullUrl` until one of `targets` fires, then puts the original back (FullImage's swap).
function swapImageSrc(
	img: HTMLImageElement,
	fullUrl: string,
	targets: ReadonlyArray<readonly [EventTarget, string, boolean?]>,
) {
	const originalSrc = img.src
	if (originalSrc === fullUrl) return
	img.src = fullUrl
	let reverted = false
	const revert = () => {
		if (reverted) return
		reverted = true
		img.src = originalSrc
		for (const [target, type, capture] of targets) target.removeEventListener(type, revert, capture)
	}
	for (const [target, type, capture] of targets) target.addEventListener(type, revert, capture)
}

const ImageEvent = UiSchema.TaggedEnum({
	Loaded: { src: Schema.String, pixelated: Schema.Boolean },
	Detected: { src: Schema.String, transparent: Schema.Boolean },
	Failed: { src: Schema.String },
})

/**
 * The image's own work: FullImage's swap to `rawSrc` while copying or dragging, and reading
 * whether it loaded, is pixel art, and has transparent corners.
 */
const AvatarImage = Mount.makeStream(
	'AvatarImage',
	{
		args: { src: Schema.String, rawSrc: Schema.NullOr(Schema.String), pad: Schema.Boolean },
	},
	(img: HTMLImageElement, first, changes) =>
		Stream.callback<typeof ImageEvent.Type>((queue) =>
			Effect.gen(function* () {
				let args = first
				let detectingSource: string | undefined
				let timeout: number | undefined
				const window = img.ownerDocument.defaultView ?? globalThis.window
				const clear = () => {
					if (timeout !== undefined) window.clearTimeout(timeout)
					timeout = undefined
				}
				const emit = (event: typeof ImageEvent.Type) => Queue.offerUnsafe(queue, event)
				const detected = (src: string, transparent: boolean) =>
					emit(ImageEvent.Detected({ src, transparent }))
				const onLoad = () => {
					const { src } = args
					const source = img.currentSrc
					if (detectingSource === source) return
					emit(ImageEvent.Loaded({ src, pixelated: !!img.naturalWidth && img.naturalWidth < 32 }))
					if (!args.pad) return
					const known = knownTransparentCorners.get(source)
					if (known !== undefined) {
						clear()
						detectingSource = undefined
						return detected(src, known)
					}
					detectingSource = source
					clear()
					if (canReadImagePixels(source) || img.crossOrigin === 'anonymous') {
						const transparent = detectTransparentCorners(img)
						if (transparent !== null) {
							detectingSource = undefined
							rememberTransparentCorners(source, transparent)
							return detected(src, transparent)
						}
					}
					const probe = new Image()
					let finished = false
					probe.crossOrigin = 'anonymous'
					probe.onload = () => {
						if (finished || img.currentSrc !== source) return
						finished = true
						detectingSource = undefined
						clear()
						const transparent = detectTransparentCorners(probe)
						if (transparent !== null) rememberTransparentCorners(source, transparent)
						detected(src, transparent ?? false)
					}
					probe.onerror = () => {
						if (finished || img.currentSrc !== source) return
						finished = true
						detectingSource = undefined
						clear()
						detected(src, false)
					}
					timeout = window.setTimeout(() => {
						if (img.currentSrc !== source) return
						finished = true
						detectingSource = undefined
						timeout = undefined
						detected(src, false)
					}, DETECTION_TIMEOUT_MS)
					probe.src = source
				}
				const onError = (event: Event) => {
					clear()
					detectingSource = undefined
					debug('Avatar image failed to load:', args.src, event)
					emit(ImageEvent.Failed({ src: args.src }))
				}
				const onContextMenu = () => {
					if (!args.rawSrc) return
					swapImageSrc(img, args.rawSrc, [
						[window, 'focus'],
						[window, 'pointerdown', true],
						[window, 'keydown', true],
						[window, 'pointermove', true],
						[window, 'wheel', true],
						[window, 'touchstart', true],
					])
				}
				const onPointerDown = (event: PointerEvent) => {
					if (!args.rawSrc || event.button !== 0) return
					swapImageSrc(img, args.rawSrc, [
						[window, 'pointerup', true],
						[img, 'dragend'],
					])
				}
				img.addEventListener('load', onLoad)
				img.addEventListener('error', onError)
				img.addEventListener('contextmenu', onContextMenu)
				img.addEventListener('pointerdown', onPointerDown)
				yield* Effect.addFinalizer(() =>
					Effect.sync(() => {
						clear()
						img.removeEventListener('load', onLoad)
						img.removeEventListener('error', onError)
						img.removeEventListener('contextmenu', onContextMenu)
						img.removeEventListener('pointerdown', onPointerDown)
					}),
				)
				if (img.complete && !knownTransparentCorners.has(img.currentSrc)) {
					if (img.naturalWidth > 0) onLoad()
					else emit(ImageEvent.Failed({ src: args.src }))
				}
				yield* Effect.forkScoped(
					Stream.runForEach(changes, (next) =>
						Effect.sync(() => {
							if (next.src !== args.src) {
								clear()
								detectingSource = undefined
							}
							args = next
						}),
					),
				)
			}),
		),
)

const Message = UiSchema.TaggedEnum({
	SawPending: {},
	Image: { event: ImageEvent },
})

const PLACEHOLDER_ATTRIBUTES: Record<string, string> = {
	'xml:space': 'preserve',
	'fill-rule': 'evenodd',
	'stroke-linecap': 'round',
	'stroke-linejoin': 'round',
	'stroke-miterlimit': '1.5',
	'clip-rule': 'evenodd',
	viewBox: '0 0 104 104',
	'aria-hidden': 'true',
}

function hash(str: string): number {
	let out = 0
	for (let i = 0; i < str.length; i++) {
		out = (out << 5) - out + str.charCodeAt(i)
		out |= 0
	}
	return out
}

/**
 * An icon or profile picture, or the cube placeholder when there is none or it fails. `cacheIcon`
 * shows a remote icon through the App's icon cache. Style its root with the `class` prop.
 */
export const Avatar = Html.component({
	name: 'Avatar',
	props: Schema.Struct({
		src: Schema.optional(Schema.NullOr(Schema.String)),
		rawSrc: Schema.optional(Schema.NullOr(Schema.String)),
		alt: Schema.optional(Schema.String),
		size: Schema.optional(Schema.String),
		circle: Schema.optional(Schema.Boolean),
		noShadow: Schema.optional(Schema.Boolean),
		padTransparentCorners: Schema.optional(Schema.Boolean),
		loading: Schema.optional(Schema.Literals(['eager', 'lazy'])),
		raised: Schema.optional(Schema.Boolean),
		tintBy: Schema.optional(Schema.NullOr(Schema.String)),
		cacheIcon: Schema.optional(Schema.Boolean),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({
		fadeIn: Schema.Boolean,
		// Each one holds for the source it was read from, so a new source starts fresh.
		loaded: Schema.NullOr(Schema.Struct({ src: Schema.String, pixelated: Schema.Boolean })),
		corners: Schema.NullOr(Schema.Struct({ src: Schema.String, transparent: Schema.Boolean })),
		failed: Schema.NullOr(Schema.String),
	}),
	message: Message,
	queries: {
		icon: {
			query: CachedIcon,
			args: ({ props }) => (props.cacheIcon ? cachedIconArgs(props.src) : undefined),
			dropPrevious: true,
			onChange: (result) =>
				AsyncResult.isSuccess(result) && !result.waiting ? undefined : Message.SawPending(),
		},
	},
}).make({
	init: () => ({ fadeIn: false, loaded: null, corners: null, failed: null }),
	update: ($, message) =>
		Message.match(message, {
			SawPending: () => ($.model.fadeIn ? $.model : $.evolve({ fadeIn: true })),
			Image: ({ event }) =>
				ImageEvent.match(event, {
					Loaded: ({ src, pixelated }) => $.evolve({ loaded: { src, pixelated } }),
					Detected: ({ src, transparent }) => $.evolve({ corners: { src, transparent } }),
					Failed: ({ src }) => $.evolve({ failed: src }),
				}),
		}),
	view: (h, model) => {
		const {
			src = null,
			rawSrc = null,
			alt = '',
			size = '2rem',
			circle = false,
			noShadow = false,
			padTransparentCorners = false,
			loading = 'eager',
			raised = false,
			tintBy = null,
			cacheIcon = false,
		} = h.props
		const cssSize = LEGACY_PRESETS[size] ?? size
		const cached = cachedIconState(src, h.queries.icon)
		const cachedSrc = cacheIcon ? cached.src : (src ?? undefined)
		const pending = cacheIcon && cached.pending
		const isCachedIcon = cacheIcon && !!cachedSrc && cachedSrc !== src

		if (cachedSrc && model.failed !== cachedSrc) {
			const loaded = model.loaded?.src === cachedSrc ? model.loaded : null
			const read = model.corners?.src === cachedSrc ? model.corners.transparent : undefined
			const transparent = read ?? knownTransparentCorners.get(cachedSrc)
			return h.img
				.attr(scoped, '')
				.attr('src', cachedSrc)
				.attrs({
					crossorigin: isCachedIcon ? 'anonymous' : undefined,
					alt,
					loading,
				})
				.class(
					'avatar shrink-0',
					h.props.class,
					circle && 'circle',
					padTransparentCorners && transparent === undefined && 'detecting',
					noShadow && 'no-shadow',
					padTransparentCorners && transparent === true && 'padded',
					raised && 'raised',
					loaded?.pixelated === true && 'pixelated',
					model.fadeIn && 'fade-in',
					model.fadeIn && !loaded && 'fade-in-pending',
				)
				.style({ '--_size': cssSize })
				.onMount(
					AvatarImage({
						src: cachedSrc,
						rawSrc: rawSrc ?? (isCachedIcon ? src : null),
						pad: padTransparentCorners,
					}).pipe(Mount.map((event) => Message.Image({ event }))),
				)
		}
		if (pending) {
			return h.span
				.key('pending')
				.attr(scoped, '')
				.class(
					'avatar shrink-0 animate-pulse',
					h.props.class,
					circle && 'circle',
					noShadow && 'no-shadow',
					raised && 'raised',
				)
				.style({ '--_size': cssSize })
				.attr('aria-hidden', 'true')
		}
		const tint = tintBy ? hash(tintBy) % 360 : null
		return h.svg
			.key('placeholder')
			.attr(scoped, '')
			.class(
				'avatar shrink-0',
				h.props.class,
				tint !== null && 'tint',
				circle && 'circle',
				noShadow && 'no-shadow',
				raised && 'raised',
			)
			.style({
				'--_size': cssSize,
				...(tint !== null ? { '--_tint': `oklch(50% 75% ${tint})` } : {}),
			})
			.attrs(PLACEHOLDER_ATTRIBUTES)
			.children(
				h.path.attr(scoped, '').attrs({ fill: 'none', d: 'M0 0h103.4v103.4H0z' }),
				h.path.attr(scoped, '').attrs({
					fill: 'none',
					stroke: '#9a9a9a',
					'stroke-width': '5',
					d: 'M51.7 92.5V51.7L16.4 31.3l35.3 20.4L87 31.3 51.7 11 16.4 31.3v40.8l35.3 20.4L87 72V31.3L51.7 11',
				}),
			)
	},
})
