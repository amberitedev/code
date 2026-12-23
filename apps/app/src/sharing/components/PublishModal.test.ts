import { ALLOWANCE_BYTES } from '@amberite/contracts/limits'
import { FileTreeSelect } from '@amberite/ui/components/base/FileTreeSelect'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { englishIntl } from '../../i18n.ts'
import { Pushes, StartedPush } from '../pushes.ts'
import { PublishModalNoDeps, PublishShare } from './PublishModal.ts'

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
