import type { Boot as BootInfo } from '@amberite/contracts/app'
import { Boot } from '@amberite/client-runtime/local'
import { Layer } from 'effect'

let boot: BootInfo | undefined

/**
 * Keeps the App's boot info for the synchronous readers below. The root provides it with `Boot`,
 * before any page renders, as `main.js` awaited the old `loadBoot`.
 */
export const BootLoaded = Layer.effectDiscard(
	Boot.useSync((info) => {
		boot = info
	}),
)

export function getBoot(): BootInfo {
	if (!boot) throw new Error('Boot info was read before the root provided BootLoaded')
	return boot
}

export const getVersion = Boot.useSync(({ version }) => version)

// These keep `@tauri-apps/plugin-os`'s names: views read them while they render.
export const platform = () => getBoot().platform
export const type = () => getBoot().platform
export const version = () => getBoot().os_version
