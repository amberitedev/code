/**
 * Checks if any modifier key (Ctrl, Alt, Meta, or Shift) is held down during an event. Takes an
 * Effect UI key or pointer payload.
 */
export function isModifierKeyDown(e: {
	readonly ctrl: boolean
	readonly alt: boolean
	readonly meta: boolean
	readonly shift: boolean
}): boolean {
	return e.ctrl || e.alt || e.meta || e.shift
}
