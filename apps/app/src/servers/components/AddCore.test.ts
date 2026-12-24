import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Redacted from 'effect/Redacted'
import { OTPField, OTPFieldEvents } from 'effect/ui/kit'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { AddCore, AddCoreEvents, ApproveCode, LookUpCode } from './AddCore.ts'

const slot = (position: number) => HtmlLocator.label(`Code character ${position}`)
const entered = (code: string) =>
	OTPFieldEvents.Updated({ value: Redacted.make(code), reason: 'input-change' })
const button = (name: string) => HtmlLocator.role('button', { name })

const scene = (steps: (scene: HtmlScene.Steps<typeof AddCore>) => void, linked?: string) =>
	Effect.map(HtmlScene.make(AddCore, { open: true, code: linked }), (scene) =>
		steps(scene.shared(I18n, englishIntl)),
	)

it.effect('looks up the code the Core shows, then approves that Core', () =>
	scene((s) =>
		s
			.childEmit(OTPField, 'code', entered('mzuxd576'))
			.expect(slot(1))
			.toHaveValue('M')
			.expect(slot(8))
			.toHaveValue('6')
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
			.expect(slot(1))
			.toHaveValue(''),
	),
)

it.effect('says why a code was refused', () =>
	scene((s) =>
		s
			.childEmit(OTPField, 'code', entered('AAAABBBB'))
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

it.effect('refuses a paste longer than a code and keeps what was typed', () =>
	scene((s) =>
		s
			.childEmit(OTPField, 'code', entered('AB'))
			.childEmit(
				OTPField,
				'code',
				OTPFieldEvents.Rejected({ value: Redacted.make('MZUX-D576-22'), reason: 'input-paste' }),
			)
			.childEmit(
				OTPField,
				'code',
				OTPFieldEvents.Updated({ value: Redacted.make('MZUXD576'), reason: 'input-paste' }),
			)
			.expect(HtmlLocator.role('alert'))
			.toHaveText('A Core code must contain exactly 8 letters or numbers.')
			.expect(slot(1))
			.toHaveValue('A')
			.expect(button('Next'))
			.toBeDisabled(),
	),
)
