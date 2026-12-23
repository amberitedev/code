/**
 * Keeps a widget with its own text and the value its owner holds in step. The owner's value comes
 * back a little after each keystroke, so one the widget reported itself must not overwrite what was
 * typed since.
 */
export const followValue = (initial: string) => {
	let held = initial
	let reported: Array<string> = []
	return {
		/** The widget's text changed to `value`, and the owner is told. */
		report: (value: string) => {
			reported.push(value)
		},
		/** The owner holds `value` now. Answers whether the widget should show it. */
		follow: (value: string) => {
			if (value === held) return false
			held = value
			const echo = reported.indexOf(value)
			if (echo !== -1) {
				reported = reported.slice(echo + 1)
				return false
			}
			reported = []
			return true
		},
	}
}
