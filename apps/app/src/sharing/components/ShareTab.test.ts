import { FocusInputOnClick } from '@amberite/ui/components/base/inputs/Input'
import type { Instance, SharedInstanceRole } from '@amberite/contracts/engine'
import { ConfirmModal } from '@amberite/ui/components/modal/ConfirmModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { ShareAction } from './ShareAction.ts'
import { ShareTabNoDeps } from './ShareTab.ts'

const instance = (role: SharedInstanceRole | null): Instance => ({
	id: 'mine',
	kind: { _tag: 'Client' },
	path: 'mine',
	installStage: 'installed',
	name: 'Skyblock',
	iconPath: null,
	iconConfig: null,
	gameVersion: '1.21.1',
	protocolVersion: null,
	loader: 'fabric',
	loaderVersion: null,
	link: null,
	sharedInstance:
		role === null
			? null
			: {
					id: 'share',
					role,
					managerId: null,
					serverManagerName: null,
					serverManagerIconUrl: null,
					linkedUserId: null,
					status: 'upToDate',
					appliedVersion: 1,
					latestVersion: 1,
					restoredFromRemote: false,
				},
	quarantined: false,
	launchBlocked: false,
	contentLocked: false,
	updateChannel: 'release',
	created: DateTime.makeUnsafe(0),
	modified: DateTime.makeUnsafe(0),
	lastPlayed: null,
	submittedTimePlayed: 0,
	recentTimePlayed: 0,
	javaPath: null,
	extraLaunchArgs: null,
	customEnvVars: null,
	memory: null,
	forceFullscreen: null,
	gameResolution: null,
	hooks: { preLaunch: null, wrapper: null, postExit: null },
	sandbox: {
		mode: null,
		allowNetwork: null,
		allowDownloads: null,
		allowDocuments: null,
		extraPaths: null,
	},
	visibleTabs: { files: true, worlds: true, screenshots: true },
})

const scene = (steps: (scene: HtmlScene.Steps<typeof ShareTabNoDeps>) => void) =>
	Effect.map(HtmlScene.make(ShareTabNoDeps, { instanceId: 'mine' }), (scene) =>
		steps(
			scene
				.shared(I18n, englishIntl)
				.loaded('friends', { userId: 'me', friends: [], blocked: [], connection: 'online' }),
		),
	)

const ana = {
	id: 'ana',
	username: 'ana',
	avatarUrl: null,
	joinedAt: '2026-01-01T00:00:00Z',
	lastPlayed: null,
	method: 'direct' as const,
}
const bo = { ...ana, id: 'bo', username: 'bo', joinedAt: null }

it.effect('offers to invite friends to an instance with no share', () =>
	scene((s) =>
		s
			.loaded('instance', instance(null))
			.loaded('members', [])
			.expect(HtmlLocator.role('button', { name: 'Invite friends' }))
			.toExist(),
	),
)

it.effect('an owner removes a member once they confirm', () =>
	scene((s) =>
		s
			.loaded('instance', instance('owner'))
			.loaded('members', [ana, bo])
			.expectMount(FocusInputOnClick({}))
			.click(HtmlLocator.role('button', { name: 'Revoke access for ana' }))
			.childEmit(ConfirmModal, 'remove', { _tag: 'Proceed' })
			.expectExact(
				ShareAction.make({
					instanceId: 'mine',
					change: { _tag: 'Remove', userId: 'ana' },
				}),
			)
			.resolve(ShareAction, { _tag: 'Acted' }),
	),
)

it.effect('an owner stops sharing once they confirm', () =>
	scene((s) =>
		s
			.loaded('instance', instance('owner'))
			.loaded('members', [])
			.expectMount(FocusInputOnClick({}))
			.click(HtmlLocator.role('button', { name: 'Stop sharing' }))
			.childEmit(ConfirmModal, 'stop', { _tag: 'Proceed' })
			.expectExact(
				ShareAction.make({ instanceId: 'mine', change: { _tag: 'StopSharing' } }),
			)
			.resolve(ShareAction, { _tag: 'Acted' }),
	),
)

it.effect('a member leaves once they confirm', () =>
	scene((s) =>
		s
			.loaded('instance', instance('member'))
			.loaded('members', [ana])
			.expectMount(FocusInputOnClick({}))
			.expect(HtmlLocator.role('button', { name: 'Revoke access for ana' }))
			.toBeAbsent()
			.click(HtmlLocator.role('button', { name: 'Leave' }))
			.childEmit(ConfirmModal, 'leave', { _tag: 'Proceed' })
			.expectExact(
				ShareAction.make({
					instanceId: 'mine',
					change: { _tag: 'Leave', sharedInstanceId: 'share' },
				}),
			)
			.resolve(ShareAction, { _tag: 'Acted' }),
	),
)
