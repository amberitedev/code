import type { AccessibleShare, JoinPreview } from '@amberite/client-runtime/queries/sharing'
import { SharedInstanceUnavailable } from '@amberite/contracts/engine'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { HtmlLocator, HtmlScene } from 'effect/ui/html/testing'

import { englishIntl } from '../../i18n.ts'
import { JoinShareEvents, JoinShareNoDeps } from './JoinShare.ts'

const preview: JoinPreview = {
	sharedInstanceId: 'share',
	name: 'Skyblock',
	iconUrl: null,
	loader: 'fabric',
	gameVersion: '1.21.1',
	modCount: 3,
	contentVersionIds: ['version'],
	externalFiles: [{ fileName: 'homemade.jar', fileType: 'mod' }],
	inviter: { name: 'ana', avatar: null },
	managerId: 'ana',
	serverManagerName: null,
	serverManagerIconUrl: null,
	instanceIconUrl: null,
	instanceIconConfig: null,
	installed: null,
}

const button = (name: string) => HtmlLocator.role('button', { name })

const joining = Effect.map(
	HtmlScene.make(JoinShareNoDeps, { source: { _tag: 'Link', inviteId: 'invite' } }),
	(scene) => scene.shared(I18n, englishIntl).keepPending('settings'),
)

it.effect('installs files Modrinth does not know in the sandbox when the user picks it', () =>
	Effect.map(joining, (scene) =>
		scene
			.loaded('sandbox', true)
			.loaded('preview', preview)
			.expect(HtmlLocator.role('cell'))
			.toHaveText('homemade.jar')
			.click(button('Sandbox and install'))
			.emitted(JoinShareEvents.Accepted({ preview, sandbox: true }))
			.emitted(JoinShareEvents.Closed({ deleted: false })),
	),
)

it.effect('without the sandbox, unknown files make not installing the main choice', () =>
	Effect.map(joining, (scene) =>
		scene
			.loaded('sandbox', false)
			.loaded('preview', preview)
			.expect(button('Install'))
			.toBeAbsent()
			.click(button("Don't install"))
			.emitted(JoinShareEvents.Closed({ deleted: false })),
	),
)

const joined = (id: string): AccessibleShare => ({
	id,
	name: id,
	icon: null,
	iconConfig: null,
	ownerId: 'ana',
	version: 1,
	gameVersion: '1.21.1',
	loader: 'fabric',
	owned: false,
})

const known = (id: string): JoinPreview => ({
	...preview,
	sharedInstanceId: id,
	name: id,
	externalFiles: [],
})

it.effect('the next share of several takes over once it is loaded, and not before', () =>
	Effect.map(
		HtmlScene.make(JoinShareNoDeps, {
			source: { _tag: 'Joined', share: joined('Skyblock') },
			review: { current: 1, total: 2 },
		}),
		(scene) =>
			scene
				.shared(I18n, englishIntl)
				.keepPending('settings')
				.loaded('sandbox', false)
				.loaded('preview', known('Skyblock'))
				.click(button('Install & review next'))
				.emitted(JoinShareEvents.Accepted({ preview: known('Skyblock'), sandbox: false }))
				.props({
					source: { _tag: 'Joined', share: joined('Oneblock') },
					review: { current: 2, total: 2 },
				})
				.expect(button('Install & review next'))
				.toBeDisabled()
				.loaded('preview', known('Oneblock'))
				.click(button('Install'))
				.emitted(JoinShareEvents.Accepted({ preview: known('Oneblock'), sandbox: false })),
	),
)

it.effect('a share that is gone says so instead of opening', () =>
	Effect.map(joining, (scene) =>
		scene
			.loaded('sandbox', false)
			.loadFailed('preview', new SharedInstanceUnavailable({ reason: 'deleted', message: 'gone' }))
			.sent(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: 'Shared instance unavailable',
						text: "This instance is no longer shared. Its content stays on this device, but it won't get updates.",
						type: 'warning',
					},
				}),
			)
			.emitted(JoinShareEvents.Closed({ deleted: true })),
	),
)
