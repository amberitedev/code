import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlScene } from 'effect/ui/html/testing'
import { Checkbox } from 'effect/ui/kit'
import { Locator } from 'effect/ui/testing'

import { FALLBACK_LOCALE, makeVIntl } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'
import { FileTreeSelect, type FileTreeSelectItem, ScrollToTop } from './FileTreeSelect.ts'

/** A row's name, which its tooltip has too. */
const entry = (name: string) => Locator.and(Locator.tag('a'), Locator.text(name))

const file = (path: string, disabled = false) => ({ path, size: 1, disabled })

const files = [
	file('config/a.toml'),
	file('config/b/c.toml'),
	file('config/run.exe', true),
	file('options.txt'),
]

const scene = (
	selected: ReadonlyArray<string>,
	steps: (scene: HtmlScene.Steps<typeof FileTreeSelect>) => void,
	items: ReadonlyArray<FileTreeSelectItem> = files,
) =>
	Effect.map(
		HtmlScene.make(FileTreeSelect, {
			items,
			selected,
		}),
		(scene) =>
			steps(scene.shared(I18n, makeVIntl(FALLBACK_LOCALE, {})).expectMount(ScrollToTop({}))),
	)

it.effect('a folder picks every file under it that can be picked', () =>
	scene(['options.txt'], (s) =>
		s.childEmit(Checkbox, 'config', { _tag: 'Toggled', checked: true }).emitted({
			_tag: 'Changed',
			selected: ['options.txt', 'config/a.toml', 'config/b/c.toml'],
		}),
	),
)

it.effect('a picked folder opens to leave one of its files out', () =>
	scene(['config/a.toml', 'config/b/c.toml'], (s) =>
		s
			.click(entry('config'))
			.emitted({ _tag: 'Opened', path: 'config' })
			.expectMount(ScrollToTop({}))
			.childEmit(Checkbox, 'config/a.toml', { _tag: 'Toggled', checked: false })
			.emitted({ _tag: 'Changed', selected: ['config/b/c.toml'] }),
	),
)

const folder = (path: string) => ({ path, type: 'directory' as const, disabled: false })

it.effect('a folder whose files are not listed is picked whole', () =>
	scene(
		['mods'],
		(s) =>
			s
				.childEmit(Checkbox, 'config', { _tag: 'Toggled', checked: true })
				.emitted({ _tag: 'Changed', selected: ['mods', 'config'] }),
		[folder('config'), folder('mods')],
	),
)

it.effect('a folder picked whole gives way to its other files once they are listed', () =>
	scene(
		['config'],
		(s) =>
			s
				.click(entry('config'))
				.emitted({ _tag: 'Opened', path: 'config' })
				.expectMount(ScrollToTop({}))
				.childEmit(Checkbox, 'config/a.toml', { _tag: 'Toggled', checked: false })
				.emitted({ _tag: 'Changed', selected: ['config/b'] }),
		[folder('config'), file('config/a.toml'), folder('config/b')],
	),
)
