import { I18n } from '@amberite/ui/providers/i18n'
import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { AddCore, AddCoreEvents, ApproveCode, LookUpCode } from './AddCore.ts'

const code = HtmlLocator.label('Code')
const button = (name: string) => HtmlLocator.role('button', { name })

const scene = (steps: (scene: HtmlScene.Steps<typeof AddCore>) => void, linked?: string) =>
	Effect.map(HtmlScene.make(AddCore, { open: true, code: linked }), (scene) =>
		steps(scene.shared(I18n, englishIntl).expectMount(FocusInputOnClick({}))),
	)

it.effect('looks up the code the Core shows, then approves that Core', () =>
	scene((s) =>
		s
			.type(code, 'mzux-d576')
			.expect(code)
			.toHaveValue('MZUX-D576')
			.click(button('Next'))
			.expectExact(LookUpCode.make({ code: 'MZUXD576' }))
			.resolve(LookUpCode, { _tag: 'FoundCore', code: 'MZUXD576', name: 'Basement PC' })
			.expect(Locator.text('Basement PC'))
			.toExist()
			.click(button('Approve'))
			.expectExact(ApproveCode.make({ code: 'MZUXD576' }))
			.resolve(ApproveCode, { _tag: 'Approved' })
			.emitted(AddCoreEvents.Added())
			.emitted(AddCoreEvents.Hide())
			// The form is back, empty, for the next time it opens.
			.expectMount(FocusInputOnClick({}))
			.expect(code)
			.toHaveValue(''),
	),
)

it.effect('says why a code was refused', () =>
	scene((s) =>
		s
			.type(code, 'AAAABBBB')
			.click(button('Next'))
			.resolve(LookUpCode, {
				_tag: 'Failed',
				message: 'Code invalid. Please check your Core and try again.',
			})
			.expect(HtmlLocator.role('alert'))
			.toHaveText('Code invalid. Please check your Core and try again.'),
	),
)

it.effect('looks up the code an approve link brought, without asking for it', () =>
	scene(
		(s) =>
			s
				.expectExact(LookUpCode.make({ code: 'MZUXD576' }))
				.resolve(LookUpCode, { _tag: 'FoundCore', code: 'MZUXD576', name: 'Basement PC' })
				.expect(button('Approve'))
				.toExist(),
		'mzux-d576',
	),
)
