import { ALLOWANCE_BYTES } from '@amberite/contracts/limits'
import { FileTreeSelect } from '@amberite/ui/components/base/FileTreeSelect'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { Pushes, StartedPush } from '../pushes.ts'
import { shareFailedNotification } from '../share-errors.ts'
import { PublishModalNoDeps, PublishServer, PublishShare } from './PublishModal.ts'

const file = (path: string, shared: boolean, blocked = false) => ({
	path,
	size: 1,
	shared,
	blocked,
})

const preview = {
	sharedInstanceId: 'share',
	latestVersion: 2,
	diffs: [],
	files: [file('options.txt', true), file('servers.dat', false), file('saves/world', false, true)],
}

const picks = (...selected: ReadonlyArray<string>) => ({ _tag: 'Changed' as const, selected })

/** The review's own, before the one in the players question. */
const cancelReview = Locator.make('the first Cancel', (root) =>
	HtmlLocator.role('button', { name: 'Cancel' }).all(root).slice(0, 1),
)
const pushButton = HtmlLocator.role('button', { name: 'Push update' })

it.effect('pushes the files the owner ticked and drops the ones they unticked', () =>
	Effect.map(
		HtmlScene.make(PublishModalNoDeps, { instanceId: 'mine', serverCoreId: 'home' }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('storage', { used: 0, allowance: ALLOWANCE_BYTES, shares: [] })
				.loaded('preview', preview)
				.expect(pushButton)
				.toBeDisabled()
				.childEmit(FileTreeSelect, picks('servers.dat'))
				.click(pushButton)
				.sent(Pushes, StartedPush({ instanceId: 'mine' }))
				.expectExact(
					PublishShare.make({
						instanceId: 'mine',
						filePaths: ['servers.dat'],
						removedPaths: ['options.txt'],
						serverCoreId: 'home',
					}),
				)
				.resolve(PublishShare, 'share')
				.emitted({ _tag: 'Closed', pushed: 'share', restart: false }),
	),
)

it.effect('asks before a restart disconnects players, and can leave the server running', () =>
	Effect.map(
		HtmlScene.make(PublishModalNoDeps, {
			instanceId: 'mine',
			serverCoreId: 'home',
			servers: [
				{
					coreId: 'home',
					serverId: 'survival',
					name: 'Survival',
					online: true,
					players: 2,
					linked: {
						id: 'mine',
						name: 'Skyblock',
						sharedInstanceId: 'share',
						version: 1,
						state: 'upToDate',
						error: null,
					},
				},
			],
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loaded('storage', { used: 0, allowance: ALLOWANCE_BYTES, shares: [] })
				.loaded('preview', preview)
				.click(HtmlLocator.role('button', { name: 'Push and restart' }))
				.expect(Locator.text('2 players are on the server', { exact: false }))
				.toExist()
				.click(HtmlLocator.role('button', { name: 'Apply on next stop' }))
				// The share has it all already: only the server is behind.
				.emitted({ _tag: 'Closed', pushed: 'share', restart: false }),
	),
)

it.effect('warns before a push goes over the account storage', () =>
	Effect.map(
		HtmlScene.make(PublishModalNoDeps, { instanceId: 'mine', serverCoreId: null }),
		(scene) => {
			const warning = Locator.text('This push may need more than your 3 GiB', { exact: false })
			scene
				.shared(I18n, englishIntl)
				.loaded('storage', { used: ALLOWANCE_BYTES - 1, allowance: ALLOWANCE_BYTES, shares: [] })
				.loaded('preview', {
					...preview,
					files: [{ ...file('world.zip', false), size: 1024 }],
				})
				.expect(warning)
				.toBeAbsent()
				.childEmit(FileTreeSelect, picks('world.zip'))
				.expect(warning)
				.toExist()
		},
	),
)

it.effect("a server's own share is pushed with nothing changed, and stays open until it is", () =>
	Effect.map(
		HtmlScene.make(PublishModalNoDeps, {
			instanceId: 'smp',
			serverCoreId: null,
			server: { coreId: 'home', running: true, thenPlay: true },
		}),
		(scene) => {
			const push = HtmlLocator.role('button', { name: 'Push update and play' })
			scene
				.shared(I18n, englishIntl)
				.loaded('storage', { used: 0, allowance: ALLOWANCE_BYTES, shares: [] })
				.loaded('preview', preview)
				.click(push)
				.expectExact(
					PublishServer.make({
						coreId: 'home',
						serverId: 'smp',
						filePaths: [],
						removedPaths: [],
						restart: false,
					}),
				)
				.expect(push)
				.toBeDisabled()
				.expect(cancelReview)
				.toBeDisabled()
				.keepPending(PublishServer)
				.childEmit(NewModal, 'review', { _tag: 'Hide' })
				.resolve(PublishServer, 'share')
				.emitted({ _tag: 'Closed', pushed: 'share', restart: false })
		},
	),
)

it.effect('restarts a running server for changed content, and closes when the share is gone', () =>
	Effect.gen(function* () {
		const server = { coreId: 'home', running: true, thenPlay: false }
		const props = { instanceId: 'smp', serverCoreId: null, server }
		const changed = yield* HtmlScene.make(PublishModalNoDeps, props)
		changed
			.shared(I18n, englishIntl)
			.loaded('storage', { used: 0, allowance: ALLOWANCE_BYTES, shares: [] })
			.loaded('preview', {
				...preview,
				diffs: [
					{
						type: 'added',
						projectId: 'sodium',
						projectName: 'Sodium',
						fileName: null,
						currentVersionName: null,
						newVersionName: null,
					},
				],
			})
			.click(HtmlLocator.role('button', { name: 'Push and restart' }))
			.expectExact(
				PublishServer.make({
					coreId: 'home',
					serverId: 'smp',
					filePaths: [],
					removedPaths: [],
					restart: true,
				}),
			)
			.resolve(PublishServer, 'share')
			.emitted({ _tag: 'Closed', pushed: 'share', restart: true })
		const gone = yield* HtmlScene.make(PublishModalNoDeps, props)
		gone
			.shared(I18n, englishIntl)
			.loaded('storage', { used: 0, allowance: ALLOWANCE_BYTES, shares: [] })
			.loaded('preview', null)
			.sent(
				Notifications,
				shareFailedNotification(englishIntl, { kind: 'deleted', reason: '' }, true),
			)
			.emitted({ _tag: 'Closed', pushed: null })
	}),
)
