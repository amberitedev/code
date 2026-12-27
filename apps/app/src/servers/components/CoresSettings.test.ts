import type { ListedCore } from '@amberite/contracts/backend'
import { PROTOCOL_VERSION, type StorageStatus } from '@amberite/contracts/core'
import { OwnedSelect } from '@amberite/ui/components/base/Combobox'
import { SliderField } from '@amberite/ui/components/base/Slider'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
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
			.expect(Locator.text('Online'))
			.toExist()
			.childEmit(OwnedSelect, 'picker', { _tag: 'Selected', value: 'attic' })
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

it.effect('a Core no longer on the account can still be removed', () =>
	Effect.map(HtmlScene.make(CoresSettings, {}), (s) => {
		s.shared(I18n, englishIntl)
			.loaded('cores', [core('home', 'Home')])
			.loaded('reachable', 'notOnAccount')
			.expect(Locator.text('Offline'))
			.toExist()
			.click(HtmlLocator.role('button', { name: 'Remove Core' }))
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

it.effect('keeps a storage limit between two stops, and lends any limit typed in', () =>
	Effect.map(HtmlScene.make(CoresSettings, {}), (s) => {
		const limit = HtmlLocator.role('slider', { name: 'Storage limit in GiB' })
		s.shared(I18n, englishIntl)
			.loaded('cores', [core('home', 'Home')])
			.loaded('reachable', 'online')
			.loaded('health', health(PROTOCOL_VERSION))
			.loaded('storage', { ...storage, cap: 23 * GiB })
			.loaded('shared', { used: 0, allowance: 0, shares: [] })
			.expectNone()
			.expect(limit)
			.toHaveValue('23')
			.childEmit(SliderField, 'Storage limit in GiB', { _tag: 'Entered', value: 27 })
			.expectExact(SaveCoreStorage.make({ core: home, change: { storageCap: 27 * GiB } }))
			.resolve(SaveCoreStorage, { _tag: 'Saved' })
			.change(limit, '24')
			.expectExact(SaveCoreStorage.make({ core: home, change: { storageCap: 20 * GiB } }))
			.resolve(SaveCoreStorage, { _tag: 'Saved' })
	}),
)
