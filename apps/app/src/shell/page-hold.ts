import * as Effect from 'effect/Effect'
import { Mount } from 'effect/ui'

import type { AppRoute } from '../routes.ts'

/**
 * The page a route shows. A move to another page keeps the current one on screen until the new one
 * is ready, as the old App's `<Suspense>` did; a move within a page, such as a tab or a filter,
 * shows at once.
 */
export const pageOf = (route: typeof AppRoute.Type): string => {
	switch (route._tag) {
		case 'ServerManageOverview':
		case 'ServerManagePlay':
		case 'ServerManageContent':
		case 'ServerManageContentFilter':
		case 'ServerManageFiles':
		case 'ServerManageBackups':
		case 'ServerManageAccess':
		case 'ServerManageHistory':
			return `server/${route.params.id}`
		case 'User':
		case 'UserProjects':
			return `user/${route.params.user}`
		case 'Description':
		case 'Versions':
		case 'Version':
		case 'Gallery':
			return `project/${route.params.id}`
		case 'InstanceContent':
		case 'InstanceWorlds':
		case 'InstanceShare':
		case 'InstanceHistory':
		case 'InstanceContentFilter':
		case 'InstanceFiles':
		case 'InstanceScreenshots':
		case 'InstanceLogs':
			return `instance/${route.params.id}`
		case 'ShareInvite':
			return `share/${route.params.inviteId}`
		case 'NotFound':
			return 'not-found'
		default:
			return route._tag
	}
}

/** Marks the element a page waits in, unseen, until it is ready. */
export const PENDING_PAGE = 'data-pending-page'

// Past this, a page that still loads shows anyway rather than leave the window stuck.
const LONGEST_HOLD_MS = 5000
// Queries a page reads from the cache still answer a render after it mounts.
const QUIET_FRAMES = 2

/**
 * Ends once the page inside its element is ready to show: it has rendered for a few frames with
 * no loading bar running and nothing marked `data-loading`.
 */
export const PageReady = Mount.make('PageReady', {}, (element: HTMLElement) =>
	Effect.callback<void>((resume) => {
		const started = performance.now()
		let quiet = 0
		let frame = requestAnimationFrame(function check() {
			const loading = element.querySelector('[data-loading], .modrinth-loading-bar.active')
			quiet = loading === null ? quiet + 1 : 0
			if (quiet >= QUIET_FRAMES || performance.now() - started > LONGEST_HOLD_MS)
				return resume(Effect.void)
			frame = requestAnimationFrame(check)
		})
		return Effect.sync(() => cancelAnimationFrame(frame))
	}),
)
