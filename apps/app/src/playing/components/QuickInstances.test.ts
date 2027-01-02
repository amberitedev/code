import { OpenMenusOnShiftEnter } from '@amberite/ui/components/floating/ActionMenu'
import { I18n } from '@amberite/ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { Menu, MenuEvents } from 'effect/ui/kit/Menu'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { clientSettings } from '../../settings/fixtures.ts'
import { RemoveInstance } from '../commands.ts'
import { instance } from '../testInstance.ts'
import { DeleteInstanceModal, DeleteInstanceModalEvents } from './DeleteInstanceModal.ts'
import { GoHome } from './InstanceFrame.ts'
import {
	DragDivider,
	MeasureRoom,
	QuickInstancesNoDeps,
	SaveQuickInstanceCount,
} from './QuickInstances.ts'

const rail = (quickInstanceCount: number, activeId: string | null = null) =>
	Effect.map(HtmlScene.make(QuickInstancesNoDeps, { activeId }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('instances', [instance('One'), instance('Two'), instance('Three')])
			.loaded('hidden', [])
			.loaded('processes', [])
			.loaded('cores', [])
			.loaded('settings', { ...clientSettings, quickInstanceCount })
			.mounted(MeasureRoom, 10)
			.expectMount(OpenMenusOnShiftEnter({})),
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

it.effect('goes home once the instance of the open page is deleted', () => {
	const open = instance('One')
	return Effect.map(rail(20, open.id), (scene) =>
		scene
			.mounted(DragDivider, null)
			.childEmit(Menu, open.id, MenuEvents.Picked({ value: 'delete' }))
			.childEmit(DeleteInstanceModal, 'delete-instance', DeleteInstanceModalEvents.Confirmed())
			.resolve(RemoveInstance, Component.noop)
			.expectExact(GoHome.make())
			.resolve(GoHome, Component.noop),
	)
})
