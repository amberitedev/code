import type { PackExportCandidate } from '@amberite/contracts/engine'
import { FileTreeSelect } from '@amberite/ui/components/base/FileTreeSelect'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { Popups, StartedModpackExport } from '../../shell/popups.ts'
import { instance } from '../testInstance.ts'
import { ChooseModpackFile, ExportModpackModalNoDeps } from './ExportModpackModal.ts'

const candidate = (
	path: string,
	type: PackExportCandidate['type'],
	defaultSelected: boolean,
): PackExportCandidate => ({ path, type, disabled: false, defaultSelected })

const path = 'C:/Packs/Skyblock.mrpack'
const chooseFile = ChooseModpackFile.make({ name: 'Skyblock', versionId: '1.0.0' })
const started = (include: ReadonlyArray<string>) =>
	StartedModpackExport({
		instanceId: 'Skyblock',
		path,
		name: 'Skyblock',
		versionId: '1.0.0',
		description: null,
		include,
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

it.effect('picking a place closes the popup and exports what belongs in a modpack', () =>
	Effect.map(opened, (scene) =>
		scene
			.click(exportButton)
			.expectExact(chooseFile)
			.resolve(ChooseModpackFile, null)
			.click(exportButton)
			.resolve(ChooseModpackFile, path)
			.sent(Popups, started(['config']))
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
			.resolve(ChooseModpackFile, path)
			.sent(Popups, started(['config/b.toml']))
			.emitted({ _tag: 'Closed' }),
	),
)
