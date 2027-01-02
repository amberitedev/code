import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { BlockedProgramsNoDeps } from './BlockedPrograms.ts'

const scene = Effect.map(
	HtmlScene.make(BlockedProgramsNoDeps, { instanceId: 'local:a' }),
	(scene) => scene.shared(I18n, englishIntl),
)
const section = Locator.tag('section')

it.effect('says which program was blocked and what to do about it', () =>
	Effect.map(scene, (s) =>
		s
			.loaded('blocked', [
				{ address: '127.0.0.1:5432', name: 'postgres.exe', reason: 'networkOff' },
				{ address: '[::1]:80', name: null, reason: 'neverAllowed' },
			])
			.expect(section)
			.toHaveText(/postgres\.exe.*127\.0\.0\.1:5432.*Turn on “Access network” to allow it/s)
			.expect(section)
			.toHaveText(/Unknown program.*\[::1\]:80.*Always blocked for your safety/s),
	),
)

it.effect('claims nothing where nobody looked', () =>
	Effect.map(scene, (s) => s.loaded('blocked', null).expect(section).toBeAbsent()),
)

it.effect('says so when nothing was blocked', () =>
	Effect.map(scene, (s) =>
		s
			.loaded('blocked', [])
			.expect(section)
			.toHaveText(/No connections to programs were blocked\./),
	),
)
