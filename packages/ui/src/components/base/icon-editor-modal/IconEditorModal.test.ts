import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'
import { it } from '@effect/vitest'

import { FALLBACK_LOCALE, makeVIntl } from '../../../composables/i18n.ts'
import { I18n } from '../../../providers/i18n.ts'
import { backgroundOptions, getIconSymbolAsset } from './editor-catalog.ts'
import { IconEditorModal, IconEditorModalEvents, ScrollBackgrounds } from './IconEditorModal.ts'

const blue = backgroundOptions.find((option) => option.id === 'blue')?.background
const orange = backgroundOptions.find((option) => option.id === 'orange')?.background

it.effect('opens on the icon it was given and saves what the user picks', () =>
	Effect.map(
		HtmlScene.make(IconEditorModal, {
			open: true,
			config: blue === undefined ? null : { background: blue, symbol: 'chest' },
			recents: [],
			saving: false,
		}),
		(scene) =>
			scene
				.shared(I18n, makeVIntl(FALLBACK_LOCALE, {}))
				.expectMount(ScrollBackgrounds({}))
				.expect(
					Locator.and(
						HtmlLocator.role('button', { name: 'Chest' }),
						Locator.attr('aria-pressed', 'true'),
					),
				)
				.toExist()
				.click(HtmlLocator.role('button', { name: 'Orange' }))
				.click(HtmlLocator.role('button', { name: 'Cake' }))
				.click(HtmlLocator.role('button', { name: 'Save icon' }))
				.emitted(
					IconEditorModalEvents.Save({
						config: { background: orange ?? { type: 'color', value: '' }, symbol: 'cake' },
						symbolAsset: getIconSymbolAsset('cake') ?? '',
					}),
				),
	),
)
