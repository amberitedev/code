import type { PackExportCandidate } from '@amberite/contracts/engine'
import { FileTreeSelect } from '@amberite/ui/components/base/FileTreeSelect'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { AddedPopup, Popups } from '../../shell/popups.ts'
import { instance } from '../testInstance.ts'
import { ExportModpack, ExportModpackModalNoDeps } from './ExportModpackModal.ts'

const candidate = (
	path: string,
	type: PackExportCandidate['type'],
	defaultSelected: boolean,
): PackExportCandidate => ({ path, type, disabled: false, defaultSelected })

const exported = (include: ReadonlyArray<string>) =>
	ExportModpack.make({
		instanceId: 'Skyblock',
		name: 'Skyblock',
		versionId: '1.0.0',
		description: '',
		include,
		fileType: 'Modrinth modpack',
	})

const inputBox = (field: number) =>
	Locator.inside(
		Locator.make(`field ${field}`, (root) =>
			Locator.tag('label')
				.all(root)
				.slice(field, field + 1),
		),
		Locator.className('self-stretch'),
	)

const opened = Effect.map(
	HtmlScene.make(ExportModpackModalNoDeps, { open: true, instance: instance('Skyblock') }),
	(scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('candidates', { instanceId: 'Skyblock', parent: null }, [
				candidate('config', 'directory', true),
				candidate('saves', 'directory', false),
			])
			.expectMount(inputBox(0), FocusInputOnClick())
			.expectMount(inputBox(1), FocusInputOnClick()),
)
const exportButton = HtmlLocator.role('button', { name: 'Export' })

it.effect('an export takes what belongs in a modpack until the user picks', () =>
	Effect.map(opened, (scene) =>
		scene
			.click(exportButton)
			.expectExact(exported(['config']))
			.resolve(ExportModpack, 'C:/Packs/Skyblock.mrpack')
			.sent(Popups, AddedPopup.ExportComplete({ path: 'C:/Packs/Skyblock.mrpack' }))
			.emitted({ _tag: 'Closed' }),
	),
)

it.effect('opening a folder lists its files, and the export takes the ones picked', () =>
	Effect.map(opened, (scene) =>
		scene
			.childEmit(FileTreeSelect, 'files', { _tag: 'Opened', path: 'config' })
			.loaded('candidates', { instanceId: 'Skyblock', parent: 'config' }, [
				candidate('config/a.toml', 'file', true),
				candidate('config/b.toml', 'file', true),
			])
			.childEmit(FileTreeSelect, 'files', { _tag: 'Changed', selected: ['config/b.toml'] })
			.click(exportButton)
			.expectExact(exported(['config/b.toml']))
			.resolve(ExportModpack, null),
	),
)
