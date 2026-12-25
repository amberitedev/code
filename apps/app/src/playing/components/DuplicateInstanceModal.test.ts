import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component } from 'effect/ui'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { DuplicateInstance } from '../commands.ts'
import { CopiedIcon, SetCopiedIcon } from '../icons.ts'
import { copyName } from '../instance.ts'
import { instance } from '../testInstance.ts'
import { DuplicateInstanceModalNoDeps } from './DuplicateInstanceModal.ts'

const pictured = instance('Survival', { iconPath: 'icon.png' })

const duplicating = Effect.map(
	HtmlScene.make(DuplicateInstanceModalNoDeps, { open: true, instance: pictured }),
	(scene) => scene.shared(I18n, englishIntl).expectMount(FocusInputOnClick({})),
)

const duplicated = (scene: Effect.Success<typeof duplicating>) =>
	scene
		.click(HtmlLocator.role('button', { name: 'Duplicate' }))
		.expectExact(DuplicateInstance.make({ instanceId: 'Survival', name: copyName('Survival') }))
		.resolve(DuplicateInstance, 'copy')

it.effect('a removed icon is removed from the copy once it exists', () =>
	Effect.map(duplicating, (scene) =>
		duplicated(scene.click(HtmlLocator.role('button', { name: 'Remove image' })))
			.expectExact(SetCopiedIcon.make({ instanceId: 'copy', icon: CopiedIcon.cases.None.make({}) }))
			.resolve(SetCopiedIcon, Component.noop)
			.emitted({ _tag: 'Closed' }),
	),
)

it.effect('an unchanged icon leaves the copy as it is', () =>
	Effect.map(duplicating, (scene) => duplicated(scene).expectNone().emitted({ _tag: 'Closed' })),
)
