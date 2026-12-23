import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { CoreOffline } from '@amberite/client-runtime/instances'
import { RemoveCore } from '../removeCore.ts'
import { englishIntl } from '../../i18n.ts'
import { ServerGrid } from './ServerGrid.ts'

const attic = { id: 'attic', name: 'Attic' }

it.effect('a Core no longer on the account says so, and Remove clears it', () =>
	Effect.map(HtmlScene.make(ServerGrid, { cores: [attic], search: '' }), (s) => {
		s.shared(I18n, englishIntl)
			.loaded('servers', { coreId: 'attic' }, [])
			.loaded('reachable', { coreId: 'attic' }, 'notOnAccount')
			.expect(Locator.text('Attic is no longer on your account.'))
			.toExist()
			.expect(Locator.text("Can't reach", { exact: false }))
			.toBeAbsent()
			.click(HtmlLocator.role('button', { name: 'Remove Attic' }))
			.expectExact(RemoveCore.make({ core: attic }))
			.resolve(RemoveCore, { _tag: 'Removed' })
	}),
)

it.effect('every Core down says so, with a way to retry', () =>
	Effect.map(HtmlScene.make(ServerGrid, { cores: [attic], search: '' }), (s) => {
		s.shared(I18n, englishIntl)
			.loadFailed('servers', { coreId: 'attic' }, new CoreOffline({ coreId: 'attic' }))
			.loaded('reachable', { coreId: 'attic' }, 'offline')
			.expect(Locator.text("Can't reach your Core"))
			.toExist()
			.expect(HtmlLocator.role('button', { name: 'Try again' }))
			.toExist()
			.expect(HtmlLocator.role('button', { name: 'Core settings' }))
			.toExist()
	}),
)

it.effect('a Core with no servers offers a first one', () =>
	Effect.map(HtmlScene.make(ServerGrid, { cores: [attic], search: '' }), (s) => {
		s.shared(I18n, englishIntl)
			.loaded('servers', { coreId: 'attic' }, [])
			.loaded('reachable', { coreId: 'attic' }, 'online')
			.expect(Locator.text('No servers yet'))
			.toExist()
			.expect(HtmlLocator.role('button', { name: 'New server' }))
			.toExist()
	}),
)
