import { MinecraftAccountRequired } from '@amberite/contracts/playing'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { Component, Router } from 'effect/ui'
import { HtmlScene } from 'effect/ui/html/testing'
import { Locator } from 'effect/ui/testing'

import { JoinServerProject, PlayInstance } from '../playing/commands.ts'
import { AllowRequest, OpenedLinksView } from './opened-links.ts'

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
				.expectExact(
					Router.Push,
					PlayInstance.make({
						instanceId: 'survival',
						quickPlay: { _tag: 'Server', address: 'play.example.net' },
					}),
				)
				.resolve(Router.Push, Component.noop)
				.fail(PlayInstance, new MinecraftAccountRequired())
				.expect(openModal)
				.toExist(),
	),
)

it.effect('a server project link shows its page when no instance plays it', () =>
	Effect.map(allowed({ _tag: 'PlayServerProject', projectId: 'hypixel' }), (scene) =>
		scene
			.expectExact(JoinServerProject.make({ projectId: 'hypixel' }))
			.resolve(JoinServerProject, null)
			.expectExact(Router.Push)
			.resolve(Router.Push, Component.noop),
	),
)
