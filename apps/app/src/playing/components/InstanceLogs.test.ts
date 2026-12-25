import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { InstanceLogsNoDeps, ShowLog } from './InstanceLogs.ts'

it.effect('shows the live log of the instance, and offers no Share before it has lines', () =>
	Effect.map(HtmlScene.make(InstanceLogsNoDeps, { instanceId: 'Survival' }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('processes', [])
			.loaded('logs', [])
			.expectMount(FocusInputOnClick({}))
			.expectMount(
				ShowLog({
					where: { _tag: 'Local' },
					instanceId: 'Survival',
					source: { _tag: 'Live' },
					search: '',
					filters: ['all'],
					clears: 0,
					scrolls: 0,
					shares: 0,
				}),
			)
			.expect(HtmlLocator.role('button', { name: 'Share' }))
			.toBeAbsent(),
	),
)
