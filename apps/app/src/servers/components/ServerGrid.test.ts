import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { RemoveCore } from '../removeCore.ts'
import { ServerGrid } from './ServerGrid.ts'

const attic = { id: 'attic', name: 'Attic' }

it.effect('a Core no longer on the account says so, and Remove clears it', () =>
	Effect.map(HtmlScene.make(ServerGrid, { cores: [attic], search: '' }), (s) => {
		s.loaded('servers', { coreId: 'attic' }, [])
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
