import type { JoinPreview } from '@amberite/client-runtime/queries/sharing'
import { I18n } from '@amberite/ui/providers/i18n'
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
	contentVersionIds: ['sodium-1'],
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
	(scene) => scene.shared(I18n, englishIntl),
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
