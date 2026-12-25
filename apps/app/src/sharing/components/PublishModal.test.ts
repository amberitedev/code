import { SharingUnavailable } from '@amberite/contracts/engine'
import { FileTreeSelect } from '@amberite/ui/components/base/FileTreeSelect'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { EndedUpload, Pushes, StartedPush, StartedUpload } from '../pushes.ts'
import { ShareFailed, shareFailedNotification } from '../share-errors.ts'
import { PublishModalNoDeps, PublishServer, PublishShare, ReadPushReport } from './PublishModal.ts'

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
				.loaded('preview', preview)
				.expect(pushButton)
				.toBeDisabled()
				.childEmit(FileTreeSelect, picks('servers.dat'))
				.click(pushButton)
				.sent(Pushes, StartedPush({ instanceId: 'mine' }))
				.sent(Pushes, StartedUpload({ instanceId: 'mine' }))
				.expectExact(
					PublishShare.make({
						instanceId: 'mine',
						filePaths: ['servers.dat'],
						removedPaths: ['options.txt'],
						serverCoreId: 'home',
					}),
				)
				.resolve(PublishShare, 'share')
				.resolve(ReadPushReport, { at: 5, details: null })
				.sent(
					Pushes,
					EndedUpload({ instanceId: 'mine', ended: { at: 5, error: null, details: null } }),
				)
				.emitted({ _tag: 'Closed', pushed: 'share', restart: false }),
	),
)

const unreachable = new SharingUnavailable({ cause: null })

it.effect('an instance whose changes cannot be read says why and closes', () =>
	Effect.map(
		HtmlScene.make(PublishModalNoDeps, { instanceId: 'mine', serverCoreId: null }),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.loadFailed('preview', unreachable)
				.sent(
					Notifications,
					shareFailedNotification(
						englishIntl,
						new ShareFailed({ kind: 'network', reason: unreachable.message }),
					),
				)
				.emitted({ _tag: 'Closed', pushed: null }),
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
				.loaded('preview', preview)
				.click(HtmlLocator.role('button', { name: 'Push and restart' }))
				.expect(Locator.text('2 players are on the server', { exact: false }))
				.toExist()
				.click(HtmlLocator.role('button', { name: 'Apply on next stop' }))
				// The share has it all already: only the server is behind.
				.emitted({ _tag: 'Closed', pushed: 'share', restart: false }),
	),
)

it.effect("a server's own share is pushed with nothing changed, and stays open until it is", () =>
	Effect.map(
		HtmlScene.make(PublishModalNoDeps, {
			instanceId: 'smp',
			serverCoreId: null,
			server: { coreId: 'home', running: true, before: 'play' as const },
		}),
		(scene) => {
			const push = HtmlLocator.role('button', { name: 'Push update and play' })
			scene
				.shared(I18n, englishIntl)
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
		const server = { coreId: 'home', running: true, before: null }
		const props = { instanceId: 'smp', serverCoreId: null, server }
		const changed = yield* HtmlScene.make(PublishModalNoDeps, props)
		changed
			.shared(I18n, englishIntl)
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
			.loaded('preview', null)
			.sent(
				Notifications,
				shareFailedNotification(englishIntl, { kind: 'deleted', reason: '' }, true),
			)
			.emitted({ _tag: 'Closed', pushed: null })
	}),
)
