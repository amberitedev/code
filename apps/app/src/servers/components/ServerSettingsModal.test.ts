import { I18n } from '@amberite/ui/providers/i18n'
import { TabbedModal, TabbedModalEvents } from '@amberite/ui/components/modal/TabbedModal'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { onCore } from '../../playing/testInstance.ts'
import { ServerSettingsModal } from './ServerSettingsModal.ts'
import { PageEvents } from './settings/calls.ts'
import { ServerInstallationSettings } from './settings/ServerInstallationSettings.ts'

it.effect('stays on its page while that changes the server, then closes', () =>
	Effect.map(
		HtmlScene.make(ServerSettingsModal, {
			open: true,
			coreId: 'core',
			coreName: 'Home',
			server: onCore('survival').server,
			tab: 'installation',
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.childEmit(ServerInstallationSettings, 'installation', PageEvents.Busy({ busy: true }))
				.childEmit(TabbedModal, TabbedModalEvents.Selected({ value: 'general' }))
				.childEmit(TabbedModal, TabbedModalEvents.Hide())
				.childEmit(ServerInstallationSettings, 'installation', PageEvents.Busy({ busy: false }))
				.childEmit(TabbedModal, TabbedModalEvents.Hide())
				.emitted({ _tag: 'Closed' }),
	),
)
