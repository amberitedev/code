import { I18n } from '@amberite/effect-ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { clientSettings } from '../../settings/fixtures.ts'
import { instance } from '../testInstance.ts'
import {
	DragDivider,
	MeasureRoom,
	QuickInstancesNoDeps,
	SaveQuickInstanceCount,
} from './QuickInstances.ts'

const rail = (quickInstanceCount: number) =>
	Effect.map(HtmlScene.make(QuickInstancesNoDeps, { activeInstanceId: null }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('instances', [instance('One'), instance('Two'), instance('Three')])
			.loaded('hidden', [])
			.loaded('processes', [])
			.loaded('settings', { ...clientSettings, quickInstanceCount })
			.mounted(MeasureRoom, 10),
	)

it.effect('keeps the count the divider is dragged to', () =>
	Effect.map(rail(20), (scene) =>
		scene
			.expect(HtmlLocator.role('link', { name: 'Three' }))
			.toExist()
			.mounted(DragDivider, 0)
			.mounted(DragDivider, -2)
			.expect(HtmlLocator.role('link', { name: 'Two' }))
			.toBeAbsent()
			.mounted(DragDivider, null)
			.expectExact(SaveQuickInstanceCount.make({ count: 1 }))
			.resolve(SaveQuickInstanceCount, { _tag: 'Finished' }),
	),
)

it.effect('shows as many as fit again once dragged to the last one', () =>
	Effect.map(rail(1), (scene) =>
		scene
			.expect(HtmlLocator.role('link', { name: 'Two' }))
			.toBeAbsent()
			.mounted(DragDivider, 0)
			.mounted(DragDivider, 2)
			.mounted(DragDivider, null)
			.expectExact(SaveQuickInstanceCount.make({ count: 20 }))
			.resolve(SaveQuickInstanceCount, { _tag: 'Finished' }),
	),
)
