import { after } from '../utils/timer.ts'
const DURATION_MS = 125
const CLASS = 'theme-color-transitioning'

let cancelRemove: (() => void) | undefined

export function prepareThemeColorTransition() {
	if (typeof document === 'undefined') return

	const root = document.documentElement
	root.classList.remove(CLASS)
	void root.offsetWidth
	root.classList.add(CLASS)

	cancelRemove?.()
	cancelRemove = after(DURATION_MS, () => {
		root.classList.remove(CLASS)
		cancelRemove = undefined
	})
}
