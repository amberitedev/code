import type { Html } from 'effect/ui/html'

import { Screenshots } from '../playing/components/Screenshots.ts'
import { PageLayout } from '../shell/page-layout.ts'

/** `/screenshots`: every instance's screenshots. */
export const ScreenshotsPage = <M>(h: Html.H<M>) =>
	PageLayout(h, {
		main: h.div
			.class('box-border h-full p-6')
			.children(Screenshots(h, { key: 'screenshots', props: { instanceId: null } })),
	})
