import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../i18n.ts'
import { MemorySlider, MemorySliderEvents } from './memory-slider.ts'

const GB = 1024
const range = HtmlLocator.role('slider', { name: 'Memory' })

// On a 16 GB computer, dragged from `from` to `to` GB.
it.effect.each([
	['a marked point nearby', 2, '4.3', 4],
	['the marked point it has not left yet', 4, '4.3', 4],
	['the nearest half gigabyte', 2, '6.4', 6.5],
	['the lowest amount', 2, '0.5', 0.5],
	['all there is', 2, '16', 16],
] as const)('a drag lands on %s', ([, from, to, gb]) =>
	Effect.map(HtmlScene.make(MemorySlider, { value: from * GB, label: 'Memory' }), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.loaded('memory', 16 * GB * GB)
			.change(range, to)
			.emitted(MemorySliderEvents.Rested({ value: gb * GB })),
	),
)
