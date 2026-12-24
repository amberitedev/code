import type { Html } from 'effect/ui/html'

import { Screenshots } from '../playing/components/Screenshots.ts'
import type { PageFallback } from '../shell/CrashScreen.ts'
import { PageLayout } from '../shell/page-layout.ts'

/** `/screenshots`: every instance's screenshots. */
export const ScreenshotsPage = <M, R>(h: Html.H<M>, fallback: PageFallback<M, R>) =>
	PageLayout(h, {
		main: h.div
			.class('box-border h-full p-6')
			.children(Screenshots(h, { key: 'screenshots', fallback, props: { instanceId: null } })),
	})
