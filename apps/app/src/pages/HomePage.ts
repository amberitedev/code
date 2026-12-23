import type { Html } from 'effect/ui/html'

import { Library } from '../playing/components/Library.ts'
import type { SettingsTab } from '../settings/message.ts'
import type { PageFallback } from '../shell/CrashScreen.ts'
import { PageLayout } from '../shell/page-layout.ts'

/** `/`: what to play next, then the account's library, or the welcome screen before the first instance. */
export const HomePage = <M, R>(
	h: Html.H<M>,
	{
		onCreateInstance,
		onImport,
		onOpenAppSettings,
		fallback,
	}: {
		readonly onCreateInstance: M
		readonly onImport: M
		readonly onOpenAppSettings: (tab: SettingsTab) => M
		readonly fallback: PageFallback<M, R>
	},
) =>
	PageLayout(h, {
		main: h.div.class('contents').children(
			Library(h, {
				key: 'library',
				fallback,
				onEmit: {
					RequestedNewInstance: () => onCreateInstance,
					RequestedImport: () => onImport,
					RequestedAppSettings: ({ tab }) => onOpenAppSettings(tab),
				},
			}),
		),
	})
