import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { AnalyseLog, InstanceLogsNoDeps, ShowLog } from './InstanceLogs.ts'

const stopped = Effect.map(
	HtmlScene.make(InstanceLogsNoDeps, { instanceId: 'Survival' }),
	(scene) =>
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
			),
)

it.effect('shows the live log of the instance, and offers no Share before it has lines', () =>
	Effect.map(stopped, (scene) =>
		scene.expect(HtmlLocator.role('button', { name: 'Share' })).toBeAbsent(),
	),
)

it.effect('asks mclo.gs about the stopped game and shows its problems until dismissed', () =>
	Effect.map(stopped, (scene) =>
		scene
			.subscription('running:false', { _tag: 'StoppedRunning' })
			.expectExact(AnalyseLog.make({ instanceId: 'Survival' }))
			.resolve(AnalyseLog, [
				{ message: 'Sodium needs Fabric API.', solutions: ['Install Fabric API.'] },
			])
			.expect(Locator.text('1 problem detected'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Dismiss' }))
			.expect(Locator.text('1 problem detected'))
			.toBeAbsent(),
	),
)
