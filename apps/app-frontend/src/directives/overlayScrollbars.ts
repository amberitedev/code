import { OverlayScrollbars, type PartialOptions } from 'overlayscrollbars'
import type { ObjectDirective } from 'vue'

const defaultOverlayScrollbarsOptions = Object.freeze<PartialOptions>({
	scrollbars: {
		theme: 'os-theme-dark',
		autoHide: 'move',
		autoHideDelay: 800,
	},
})

const mergeOptions = (options: PartialOptions = {}): PartialOptions => ({
	...defaultOverlayScrollbarsOptions,
	...options,
	scrollbars: {
		...defaultOverlayScrollbarsOptions.scrollbars,
		...(options.scrollbars ?? {}),
	},
})

// `.self` keeps the element as its own scroller, for code that reads its scroll offset.
export const overlayScrollbarsDirective: ObjectDirective<HTMLElement, PartialOptions | undefined> =
	{
		mounted(el, binding) {
			const target = binding.modifiers.self ? { target: el, elements: { viewport: el } } : el
			OverlayScrollbars(target, mergeOptions(binding.value))
		},
		updated(el, binding) {
			if (binding.value === binding.oldValue) return
			const instance = OverlayScrollbars(el)
			instance?.options(mergeOptions(binding.value))
		},
		unmounted(el) {
			const instance = OverlayScrollbars(el)
			instance?.destroy()
		},
	}
