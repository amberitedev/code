import type { Html } from 'effect/ui/html'

import { JumpBackIn } from '../playing/components/JumpBackIn.ts'
import { Library } from '../playing/components/Library.ts'
import type { SettingsTab } from '../settings/message.ts'
import { PageLayout } from '../shell/page-layout.ts'

/** `/`: the worlds played lately, then this computer's library, or the welcome screen before the first instance. */
export const HomePage = <M>(
	h: Html.H<M>,
	{
		onCreateInstance,
		onImport,
		onOpenAppSettings,
	}: {
		readonly onCreateInstance: M
		readonly onImport: M
		readonly onOpenAppSettings?: (tab: SettingsTab) => M
	},
) =>
	PageLayout(h, {
		main: h.div.class('contents').children(
			JumpBackIn(h, { key: 'jump-back-in' }),
			Library(h, {
				key: 'library',
				onEmit: {
					RequestedNewInstance: () => onCreateInstance,
					RequestedImport: () => onImport,
					RequestedAppSettings: ({ tab }) => onOpenAppSettings?.(tab),
				},
			}),
		),
	})
