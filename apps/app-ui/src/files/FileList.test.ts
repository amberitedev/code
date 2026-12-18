import type { InstanceFileItem } from '@amberite/contracts/engine'
import { FocusInputOnClick } from '@amberite/effect-ui/components/base/inputs/Input'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { englishIntl } from '../i18n.ts'
import { ChangeFiles, FileList } from './FileList.ts'

const item = (path: string, type: InstanceFileItem['type']): InstanceFileItem => ({
	name: path.split('/').at(-1) ?? path,
	type,
	path,
	modified: 0,
	created: 0,
	size: type === 'file' ? 1 : null,
	count: type === 'directory' ? 1 : null,
	readOnly: false,
})

// Each text field focuses its input on a click anywhere in it: the search, and the name modal's.
const field = Locator.className('self-stretch')
const nameField = field.pipe(Locator.inside(Locator.tag('form')))
const searchField = Locator.and(field, Locator.not(nameField))

const rename = HtmlLocator.role('button', { name: 'Rename' })
const submitRename = rename.pipe(Locator.inside(Locator.tag('form')))
const renameItem = Locator.and(rename, Locator.not(submitRename))

const at = { where: { _tag: 'Local' as const }, instanceId: 'local:survival' }

it.effect('renaming a file inside a folder keeps it in that folder', () =>
	Effect.map(HtmlScene.make(FileList, at), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('files', [item('config', 'directory')])
			.expectMount(searchField, FocusInputOnClick({}))
			.expectMount(nameField, FocusInputOnClick({}))
			.click(HtmlLocator.role('button', { name: 'config' }))
			.loaded('files', [item('config/options.txt', 'file')])
			.click(renameItem)
			.type(HtmlLocator.role('textbox'), 'renamed.txt')
			.click(submitRename)
			.expectExact(
				ChangeFiles.make({
					...at,
					action: { _tag: 'Move', source: 'config/options.txt', destination: 'config/renamed.txt' },
				}),
			)
			.resolve(ChangeFiles, { _tag: 'Done', action: 'Move' }),
	),
)
