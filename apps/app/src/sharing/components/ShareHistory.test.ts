import { CallFailed } from '@amberite/client-runtime/calls'
import type { Where } from '@amberite/client-runtime/instances'
import type { ListedCore } from '@amberite/contracts/backend'
import type {
	SharedInstanceAttachment,
	SharedInstanceHistoryEntry,
} from '@amberite/contracts/engine'
import { AvatarGroupFan } from '@amberite/ui/components/base/AvatarGroup'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { assert, it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { RpcClientError } from 'effect/rpc'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { instance, onCore } from '../../playing/testInstance.ts'
import { ChangeHistory, ShareHistoryNoDeps } from './ShareHistory.ts'

const entry = (version: number): SharedInstanceHistoryEntry => ({
	version,
	created: 0,
	gameVersion: '1.21.1',
	loader: 'fabric',
	loaderVersion: '0.16.0',
	contentCount: 3,
	diffs: [],
	configFiles: [],
})

/** The part of a version's row that sits inside its button. */
const inRow = (title: string) =>
	Locator.inside(Locator.attr('aria-label', title), Locator.attr('data-avatar-group'))

const attached = (fields: Partial<SharedInstanceAttachment>): SharedInstanceAttachment => ({
	id: 'share',
	role: 'owner',
	managerId: null,
	serverManagerName: null,
	serverManagerIconUrl: null,
	linkedUserId: null,
	status: 'upToDate',
	appliedVersion: 2,
	latestVersion: 2,
	restoredFromRemote: false,
	...fields,
})

type Steps = HtmlScene.Steps<typeof ShareHistoryNoDeps>

const scene = (where: Where, instanceId: string, steps: (scene: Steps) => void) =>
	Effect.map(HtmlScene.make(ShareHistoryNoDeps, { where, instanceId }), (scene) =>
		steps(scene.shared(I18n, englishIntl)),
	)

const local: Where = { _tag: 'Local' }

const twoVersions = (s: Steps) =>
	s
		.loaded('history', [entry(2), entry(1)])
		.expectMount(inRow('No changes'), AvatarGroupFan({}))
		.expectMount(inRow('Shared'), AvatarGroupFan({}))

const owned = (steps: (scene: Steps) => void) =>
	scene(local, 'mine', (s) =>
		steps(
			twoVersions(
				s
					.loaded('instance', instance('mine', { sharedInstance: attached({}) }))
					.loaded('storage', { used: 0, allowance: 1, shares: [] }),
			),
		),
	)

const home: ListedCore = {
	id: 'home',
	name: 'Home',
	version: null,
	address: '',
	publicAddress: null,
	certFingerprint: null,
	created: '',
	lastSeen: '',
}

const historyArgs = (s: Steps) => s.queryInfo.find((query) => query.name === 'history')?.args

it.effect('keeps the latest version, which cannot be deleted', () =>
	owned((s) =>
		s
			.click(HtmlLocator.role('button', { name: 'No changes' }))
			.expect(HtmlLocator.role('button', { name: 'Delete' }))
			.toBeAbsent(),
	),
)

it.effect('deletes an older version once the owner confirms', () =>
	owned((s) =>
		s
			.click(HtmlLocator.role('button', { name: 'Shared' }))
			.click(HtmlLocator.role('button', { name: 'Delete' }))
			.childEmit(ConfirmModal, 'confirm', { _tag: 'Proceed' })
			.expectExact(
				ChangeHistory.make({
					where: local,
					instanceId: 'mine',
					change: { _tag: 'Delete', version: 1 },
				}),
			)
			.resolve(ChangeHistory, { _tag: 'Done' }),
	),
)

it.effect("shows a linked server its instance's versions, to read only", () =>
	scene({ _tag: 'Core', coreId: 'home', name: 'Home' }, 'survival', (s) => {
		const linkedInstance = {
			id: 'mine',
			name: 'Mine',
			state: 'upToDate' as const,
			error: null,
			sharedInstanceId: 'share',
			version: null,
		}
		s.loaded('servers', { coreId: 'home' }, [onCore('survival', { linkedInstance }).server])
		assert.deepStrictEqual(historyArgs(s), { where: local, instanceId: 'mine' })
		twoVersions(s)
			.click(HtmlLocator.role('button', { name: 'Shared' }))
			.expect(HtmlLocator.role('button', { name: 'Restore' }))
			.toBeAbsent()
			.expect(HtmlLocator.role('button', { name: 'Delete' }))
			.toBeAbsent()
	}),
)

const coreOff = CallFailed.unreached(
	'core',
	new RpcClientError.RpcClientDefect({ message: 'refused', cause: null }),
)

it.effect('a server whose Core cannot be reached says so, not that it has no versions', () =>
	scene({ _tag: 'Core', coreId: 'home', name: 'Home' }, 'survival', (s) =>
		s
			.loaded('servers', { coreId: 'home' }, [onCore('survival').server])
			.loadFailed('history', coreOff)
			.expect(Locator.text('Unable to load history'))
			.toExist()
			.expect(Locator.text(/^Can't reach your Core/))
			.toExist()
			.expect(Locator.text('No versions'))
			.toBeAbsent(),
	),
)

it.effect("finds a Play instance's versions on the Core of the user's that runs its server", () =>
	scene(local, 'play', (s) => {
		s.loaded(
			'instance',
			instance('play', {
				sharedInstance: attached({ role: 'member', serverManagerName: 'Survival' }),
			}),
		)
			.loaded('cores', [home])
			.loaded('servers', { coreId: 'home' }, [
				onCore('survival', { sharedInstanceId: 'share' }).server,
			])
		assert.deepStrictEqual(historyArgs(s), {
			where: { _tag: 'Core', coreId: 'home', name: 'Home' },
			instanceId: 'survival',
		})
		s.loaded('history', []).expect(Locator.text('No versions')).toExist()
	}),
)
