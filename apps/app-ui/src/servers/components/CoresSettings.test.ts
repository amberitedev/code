import type { ListedCore } from '@amberite/contracts/backend'
import type { StorageStatus } from '@amberite/contracts/core'
import { PROTOCOL_VERSION } from '@amberite/contracts/protocol'
import { FocusInputOnClick } from '@amberite/effect-ui/components/base/inputs/Input'
import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Menu } from 'effect/ui/kit'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { RemoveCore } from '../removeCore.ts'
import { CoresSettings, SaveCoreStorage, UpdateCore } from './CoresSettings.ts'

const GiB = 1024 ** 3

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

const storage: StorageStatus = {
	enabled: true,
	cap: 20 * GiB,
	egressCap: 50 * GiB,
	used: 4 * GiB,
	free: 100 * GiB,
	egressToday: 0,
	service: true,
	versions: 3,
}

// Each slider's number field focuses its input on a click anywhere in it.
const field = (section: string) =>
	Locator.className('self-stretch').pipe(
		Locator.inside(HtmlLocator.role('region', { name: section })),
	)

const health = (protocol: number) => ({ protocol, version: '0.1.0', coreId: 'home' })
const home = { id: 'home', name: 'Home' }

it.effect('picks a Core, says whether it is reached, and removes it once confirmed', () =>
	Effect.map(HtmlScene.make(CoresSettings, {}), (s) => {
		s.shared(I18n, englishIntl)
			.loaded('cores', [core('home', 'Home'), core('attic', 'Attic')])
			.loaded('reachable', 'online')
			.loaded('health', health(PROTOCOL_VERSION))
			.loaded('storage', storage)
			.loaded('shared', { used: 0, allowance: 0, shares: [] })
			.expectMount(field('Storage'), FocusInputOnClick({}))
			.expectMount(field('Daily transfer'), FocusInputOnClick({}))
			.expect(Locator.text('Online'))
			.toExist()
			.childEmit(Menu, 'picker', { _tag: 'Picked', value: 'attic' })
			.loaded('reachable', 'offline')
			.expect(Locator.text('Offline'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Remove Core' }))
			.childEmit(ConfirmModal, 'remove', { _tag: 'Proceed' })
			.expectExact(RemoveCore.make({ core: { id: 'attic', name: 'Attic' } }))
			.resolve(RemoveCore, { _tag: 'Removed' })
			.keepPending('reachable')
	}),
)

it.effect('a Core no longer on the account says so, with Remove as the way out', () =>
	Effect.map(HtmlScene.make(CoresSettings, {}), (s) => {
		s.shared(I18n, englishIntl)
			.loaded('cores', [core('home', 'Home')])
			.loaded('reachable', 'notOnAccount')
			.expect(Locator.text('This Core is no longer on your account.'))
			.toExist()
			.expect(Locator.text('Not on your account'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Remove' }))
			.childEmit(ConfirmModal, 'remove', { _tag: 'Proceed' })
			.expectExact(RemoveCore.make({ core: home }))
			.resolve(RemoveCore, { _tag: 'Removed' })
	}),
)

it.effect("changes the storage it lends the pool, on that Core's settings", () =>
	Effect.map(HtmlScene.make(CoresSettings, {}), (s) => {
		s.shared(I18n, englishIntl)
			.loaded('cores', [core('home', 'Home')])
			.loaded('reachable', 'online')
			.loaded('health', health(PROTOCOL_VERSION))
			.loaded('storage', storage)
			.loaded('shared', { used: 0, allowance: 0, shares: [] })
			.expectMount(field('Storage'), FocusInputOnClick({}))
			.expectMount(field('Daily transfer'), FocusInputOnClick({}))
			.change(HtmlLocator.role('slider', { name: 'Storage limit in GiB' }), '30')
			.expectExact(SaveCoreStorage.make({ core: home, change: { storageCap: 30 * GiB } }))
			.resolve(SaveCoreStorage, { _tag: 'SaveFailed', core: home })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Could not change Home',
						text: 'Check that the Core is online, then try again.',
						type: 'error',
					},
				}),
			)
			.expect(HtmlLocator.role('slider', { name: 'Storage limit in GiB' }))
			.toHaveValue('20')
	}),
)

it.effect('offers to update a Core that speaks an older protocol', () =>
	Effect.map(HtmlScene.make(CoresSettings, {}), (s) => {
		s.shared(I18n, englishIntl)
			.loaded('cores', [core('home', 'Home')])
			.loaded('reachable', 'online')
			.loaded('health', health(PROTOCOL_VERSION - 1))
			.loaded('storage', storage)
			.loaded('shared', { used: 0, allowance: 0, shares: [] })
			.expectMount(field('Storage'), FocusInputOnClick({}))
			.expectMount(field('Daily transfer'), FocusInputOnClick({}))
			.click(HtmlLocator.role('button', { name: 'Update this Core' }))
			.expectExact(UpdateCore.make({ core: home }))
			.resolve(UpdateCore, { _tag: 'Updating', core: home, version: '0.2.0' })
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Updating Home to 0.2.0',
						text: 'It restarts in a moment.',
						type: 'success',
					},
				}),
			)
			.expect(HtmlLocator.role('button', { name: 'Update this Core' }))
			.toBeDisabled()
	}),
)

it.effect('asks to sign in when no account is signed in', () =>
	Effect.map(HtmlScene.make(CoresSettings, {}), (s) => {
		s.shared(I18n, englishIntl)
			.loaded('cores', null)
			.expect(Locator.text('Sign in to add a Core.'))
			.toExist()
	}),
)
