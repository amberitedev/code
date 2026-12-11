import { Effect, Queue, Schema, Stream } from 'effect'
import { Mount } from 'effect/ui'

const Options = {
	text: Schema.optional(Schema.String),
	baseFontSize: Schema.optional(Schema.Number),
	minFontSize: Schema.optional(Schema.Number),
	maxFontSize: Schema.optional(Schema.Number),
	availableWidthRatio: Schema.optional(Schema.Number),
	maxContainerWidth: Schema.optional(Schema.Number),
	padding: Schema.optional(Schema.Number),
	fontFamily: Schema.optional(Schema.String),
	fontWeight: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
}

/**
 * `useDynamicFontSize`: on the container, reports the largest font size (as `1.25rem`) at which
 * `text` fits its width, again when the container resizes or the args change.
 *
 * ```ts
 * h.div.onMount(DynamicFontSize({ text: name }).pipe(Mount.map((fontSize) => Msg.Fitted({ fontSize }))))
 * ```
 */
export const DynamicFontSize = Mount.makeStream(
	'DynamicFontSize',
	{ args: Options },
	(container: HTMLElement, first, changes) =>
		Stream.callback<string>((queue) =>
			Effect.gen(function* () {
				let args = first
				let width = 0
				let last: string | undefined
				const fontFamily = first.fontFamily ?? 'inherit'
				const fontWeight = first.fontWeight ?? 'inherit'
				const measurer = yield* Effect.acquireRelease(
					Effect.sync(() => {
						const element = document.createElement('div')
						element.style.cssText = `
      position: absolute;
      top: -9999px;
      left: -9999px;
      opacity: 0;
      pointer-events: none;
      white-space: nowrap;
      font-family: ${fontFamily};
      font-weight: ${fontWeight};
    `
						element.setAttribute('aria-hidden', 'true')
						document.body.appendChild(element)
						return element
					}),
					(element) => Effect.sync(() => element.remove()),
				)
				const report = () => {
					const next = fontSizeFor(measurer, args, width)
					if (next === last) return
					last = next
					Queue.offerUnsafe(queue, next)
				}
				yield* Effect.acquireRelease(
					Effect.sync(() => {
						const observer = new ResizeObserver(([entry]) => {
							width = entry?.contentRect.width ?? 0
							report()
						})
						observer.observe(container)
						return observer
					}),
					(observer) => Effect.sync(() => observer.disconnect()),
				)
				yield* Stream.runForEach(changes, (next) =>
					Effect.sync(() => {
						args = next
						report()
					}),
				).pipe(Effect.forkScoped)
			}),
		),
)

type Args = Schema.Struct.Type<typeof Options>

const fontSizeFor = (measurer: HTMLElement, args: Args, containerWidth: number) => {
	const {
		text,
		baseFontSize = 1.25,
		minFontSize = 0.75,
		maxFontSize = 2,
		availableWidthRatio = 0.9,
		maxContainerWidth = 400,
		padding = 24,
	} = args
	if (!text || !containerWidth) return `${baseFontSize}rem`

	const measureTextWidth = (fontSize: number) => {
		measurer.style.fontSize = `${fontSize}rem`
		measurer.textContent = text
		return measurer.getBoundingClientRect().width
	}

	const availableWidth = Math.min(containerWidth * availableWidthRatio, maxContainerWidth) - padding
	if (measureTextWidth(baseFontSize) <= availableWidth) return `${baseFontSize}rem`
	if (measureTextWidth(maxFontSize) <= availableWidth) return `${maxFontSize}rem`

	let low = minFontSize
	let high = maxFontSize
	let bestSize = minFontSize
	for (let i = 0; i < 8; i++) {
		const mid = (low + high) / 2
		if (measureTextWidth(mid) <= availableWidth) {
			bestSize = mid
			low = mid
		} else {
			high = mid
		}
		if (high - low < 0.01) break
	}
	return `${Math.max(bestSize, minFontSize)}rem`
}
