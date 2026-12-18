import type { ListedCore } from '@amberite/contracts/backend'
import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { CoresSettings, RemoveCore } from './CoresSettings.ts'

const core = (id: string, name: string): ListedCore => ({
	id,
	name,
	version: '0.1.0',
	address: '192.168.1.5:8443',
	publicAddress: null,
	certFingerprint: null,
	created: '2026-12-01T00:00:00Z',
	lastSeen: '2026-12-01T00:00:00Z',
})

it.effect('lists the Cores, says which are reached, and removes one once confirmed', () =>
	Effect.map(HtmlScene.make(CoresSettings, {}), (s) => {
		s.loaded('cores', [core('home', 'Home'), core('attic', 'Attic')])
			.loaded('reachable', { coreId: 'home' }, true)
			.loaded('reachable', { coreId: 'attic' }, false)
			.expect(Locator.text('Online'))
			.toHaveCount(1)
			.expect(Locator.text('Offline'))
			.toHaveCount(1)
			.click(HtmlLocator.role('button', { name: 'Remove Attic' }))
			.childEmit(ConfirmModal, 'remove', { _tag: 'Proceed' })
			.expectExact(RemoveCore.make({ core: { id: 'attic', name: 'Attic' } }))
			.resolve(RemoveCore, { _tag: 'Removed' })
	}),
)

it.effect('asks to sign in when no account is signed in', () =>
	Effect.map(HtmlScene.make(CoresSettings, {}), (s) => {
		s.loaded('cores', null).expect(Locator.text('Sign in to add a Core.')).toExist()
	}),
)
