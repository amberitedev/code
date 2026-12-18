import type { ContentRow } from '@amberite/contracts/engine'
import { FocusInputOnClick } from '@amberite/effect-ui/components/base/inputs/Input'
import { ConfirmModal, ConfirmModalEvents } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { Locator } from 'effect/ui/testing'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Checkbox, CheckboxEvents } from 'effect/ui/kit/Checkbox'
import { it } from '@effect/vitest'

import { englishIntl } from '../../i18n.ts'
import { ChangeContent, ContentList } from './ContentList.ts'

const file = (path: string): ContentRow => ({
	path,
	file_name: path.slice('mods/'.length),
	hash: path,
	size: 1,
	enabled: true,
	locked: false,
	project_type: 'mod',
	project_id: null,
	version_id: null,
	update_version_id: null,
	modified: null,
	source_kind: null,
	embedded_metadata: null,
})

const at = { where: { _tag: 'Local' as const }, instanceId: 'local:survival' }
const toolbar = HtmlLocator.role('toolbar')
const deleteSelected = HtmlLocator.role('button', { name: 'Delete' }).pipe(Locator.inside(toolbar))

it.effect(
	'deleting selected content asks first, then deletes all of it and clears the selection',
	() =>
		Effect.map(HtmlScene.make(ContentList, at), (scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('content', [file('mods/a.jar'), file('mods/b.jar')])
				.loaded('linked', null)
				.expectMount(FocusInputOnClick({}))
				.childEmit(Checkbox, 'select:mods/a.jar', CheckboxEvents.Toggled({ checked: true }))
				.childEmit(Checkbox, 'select:mods/b.jar', CheckboxEvents.Toggled({ checked: true }))
				.click(deleteSelected)
				.expectNone()
				.childEmit(ConfirmModal, 'remove', ConfirmModalEvents.Proceed())
				.expectExact(
					ChangeContent.make({ ...at, paths: ['mods/a.jar', 'mods/b.jar'], change: 'remove' }),
				)
				.expect(toolbar)
				.toBeAbsent()
				.resolve(ChangeContent, { _tag: 'FinishedChange', paths: ['mods/a.jar', 'mods/b.jar'] }),
		),
)
