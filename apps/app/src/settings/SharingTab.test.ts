import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../i18n.ts'
import { SetHistoryKept, SharingTabNoDeps } from './SharingTab.ts'

const share = (id: string) => ({
	id,
	name: id,
	counted: true,
	used: 1024,
	size: 1024,
	cores: [],
	versions: [],
})

const scene = Effect.map(HtmlScene.make(SharingTabNoDeps, {}), (scene) =>
	scene
		.shared(I18n, englishIntl)
		.loaded('storage', {
			used: 2048,
			allowance: 1024 ** 3,
			shares: [share('a'), share('b')],
		})
		// Every version is kept now; share `a` has 12 and `b` has 3.
		.loaded('history', { kept: null, entries: { a: 12, b: 3 } })
		.loaded('instances', {})
		// The slider's number field.
		.mounted(Locator.className('self-stretch'), FocusInputOnClick),
)

const slider = HtmlLocator.role('slider', { name: 'Versions kept' })

it.effect('keeping fewer versions asks before it deletes any', () =>
	Effect.map(scene, (scene) =>
		scene
			.type(slider, '5')
			.change(slider, '5')
			.expectNone()
			.childEmit(ConfirmModal, 'confirm-kept', { _tag: 'Proceed' })
			.expectExact(SetHistoryKept)
			.resolve(SetHistoryKept, undefined),
	),
)

it.effect('keeping more than any share has saves at once', () =>
	Effect.map(scene, (scene) =>
		scene
			.type(slider, '20')
			.change(slider, '20')
			.expectExact(SetHistoryKept)
			.resolve(SetHistoryKept, undefined),
	),
)
