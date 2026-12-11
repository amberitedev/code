import type { IconBackground } from './types.ts'

export function iconBackgroundStyle(background: IconBackground) {
	if (background.type === 'color') return { backgroundColor: background.value }
	return {
		backgroundImage: `linear-gradient(to bottom, ${background.topColor}, ${background.bottomColor})`,
	}
}
