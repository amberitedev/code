import { Boot } from '@amberite/client-runtime/local'

/** `assets/stylesheets/macFix.css`. */
const cssContent = `img {
	pointer-events: none !important;
}
`

/** Stops images taking the mouse where the App says hovering misbehaves (`disable_mouseover`). */
export const useCheckDisableMouseover = () =>
	Boot.useSync((boot) => {
		if (!boot.disable_mouseover) return
		const styleElement = document.createElement('style')
		styleElement.innerHTML = cssContent
		document.head.appendChild(styleElement)
	})
