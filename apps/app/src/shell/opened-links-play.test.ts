import { MinecraftAccountRequired } from '@amberite/contracts/playing'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Router } from 'effect/ui'
import { HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import {
	InstallToPlayModal,
	InstallToPlayModalEvents,
} from '../content/components/InstallToPlayModal.ts'
import { JoinHostedServer, JoinServerProject, PlayInstance } from '../playing/commands.ts'
import { InstallServerProject } from '../content/install.ts'
import { AddedPopup, Popups } from './popups.ts'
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
			.subscription('open-requests:null', { _tag: 'OpenedRequest', request })
			.expectExact(AllowRequest.make({ request }))
			.resolve(AllowRequest, { _tag: 'AllowedRequest', request }),
	)

it.effect('a launch link shows the instance and joins its server', () =>
	Effect.map(
		allowed({
			_tag: 'LaunchInstance',
			instanceId: 'survival',
			server: 'play.example.net',
			singleplayerWorld: null,
		}),
		(scene) =>
			scene
				.expectExact(Router.Push, PlayInstance)
				.resolve(Router.Push, 'navigated')
				.fail(PlayInstance, new MinecraftAccountRequired())
				.expect(openModal)
				.toExist(),
	),
)

it.effect(
	'a server project no instance plays is offered, then installed and ready to launch',
	() => {
		const install = {
			projectId: 'smp',
			name: 'Friendly SMP',
			iconUrl: null,
			address: 'play.example.net',
			content: { kind: 'vanilla' as const, supportedGameVersions: ['1.21.1'] },
		}
		const installed = { projectId: 'smp', instanceId: 'smp-instance', name: 'Friendly SMP' }
		return Effect.map(allowed({ _tag: 'PlayServerProject', projectId: 'smp' }), (scene) =>
			scene
				.expectExact(JoinServerProject)
				.resolve(JoinServerProject, null)
				.expectExact(Router.Push, FindServerProject.make({ projectId: 'smp' }))
				.resolve(Router.Push, 'navigated')
				.resolve(FindServerProject, { _tag: 'FoundServerProject', install })
				.expectNone()
				.childEmit(InstallToPlayModal, 'install-server', InstallToPlayModalEvents.Install())
				.expectExact(InstallServerProject.make(install))
				.resolve(InstallServerProject, { _tag: 'ServerInstalled', ...installed })
				.sent(Popups, AddedPopup.ServerInstalled(installed)),
		)
	},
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
