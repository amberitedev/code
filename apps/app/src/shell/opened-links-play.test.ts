import { MinecraftAccountRequired } from '@amberite/contracts/playing'
import { I18n } from '@amberite/ui/providers/i18n'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Router } from 'effect/ui'
import { HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import {
	InstallToPlayModal,
	InstallToPlayModalEvents,
} from '../content/components/InstallToPlayModal.ts'
import type { ServerInstall } from '../content/install.ts'
import { englishIntl } from '../i18n.ts'
import { JoinHostedServer, JoinServerProject, PlayInstance } from '../playing/commands.ts'
import { InstallServer, NewInstance } from './new-instance.ts'
import { AllowRequest, FindServerProject, OpenedLinksView } from './opened-links.ts'

type Request = Parameters<typeof AllowRequest.make>[0]['request']

/** An open child modal. A Scene draws a child component as a node of its props. */
const openModal = Locator.make('an open modal', (root) => {
	const nodes = (node: typeof root): ReadonlyArray<typeof root> => [
		node,
		...(node.children ?? []).flatMap((child) => nodes(child as typeof root)),
	]
	return nodes(root).filter((node) => node.tag === undefined && node.props?.['open'] === true)
})

const allowed = (request: Request) =>
	Effect.map(HtmlScene.make(OpenedLinksView, {}), (scene) =>
		scene
			.shared(I18n, englishIntl)
			.subscription('open-requests:null', { _tag: 'OpenedRequest', request })
			.expectExact(AllowRequest.make({ request }))
			.resolve(AllowRequest, { _tag: 'AllowedRequest', request }),
	)

it.effect('a launch link joins its server without leaving the page', () =>
	Effect.map(
		allowed({
			_tag: 'LaunchInstance',
			instanceId: 'survival',
			server: 'play.example.net',
			singleplayerWorld: null,
		}),
		(scene) =>
			scene
				.expectExact(PlayInstance)
				.fail(PlayInstance, new MinecraftAccountRequired())
				.expect(openModal)
				.toExist(),
	),
)

/** A play link to the server project `smp`, which no instance plays, found to install `content`. */
const unplayed = (content: ServerInstall['content']) => {
	const install = {
		projectId: 'smp',
		name: 'Friendly SMP',
		iconUrl: null,
		address: 'play.example.net',
		content,
	}
	return Effect.map(allowed({ _tag: 'PlayServerProject', projectId: 'smp' }), (scene) => ({
		install,
		scene: scene
			.expectExact(Router.Push, JoinServerProject)
			.resolve(Router.Push, 'navigated')
			.resolve(JoinServerProject, null)
			.expectExact(FindServerProject.make({ projectId: 'smp' }))
			.resolve(FindServerProject, { _tag: 'FoundServerProject', install }),
	}))
}

it.effect('a server project no instance plays installs at once', () =>
	Effect.map(unplayed({ kind: 'vanilla', supportedGameVersions: ['1.21.1'] }), (found) =>
		found.scene.sent(NewInstance, InstallServer({ server: found.install })),
	),
)

it.effect('a server project with a modpack asks before it installs', () =>
	Effect.map(unplayed({ kind: 'modpack', projectId: 'pack', versionId: 'v1' }), (found) =>
		found.scene
			.expectNone()
			.childEmit(InstallToPlayModal, 'install-server', InstallToPlayModalEvents.Install())
			.sent(NewInstance, InstallServer({ server: found.install })),
	),
)

it.effect('a hosting link joins the server from the instance that follows it', () =>
	Effect.map(allowed({ _tag: 'PlayHostingServer', serverId: 'smp', worldId: 'world' }), (scene) =>
		scene
			.expectExact(JoinHostedServer)
			.resolve(JoinHostedServer, 'smp-instance')
			.expectExact(Router.Push)
			.resolve(Router.Push, 'navigated'),
	),
)
