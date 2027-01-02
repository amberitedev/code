import { explaining } from '@amberite/client-runtime/calls'
import { Cores } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { InstanceGroups } from '@amberite/client-runtime/queries/playing/InstanceGroups'
import { expect, it } from '@effect/vitest'
import * as Context from 'effect/Context'
import * as Deferred from 'effect/Deferred'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'

import { ActionFailed, JoinHostedServer, RemoveInstance, SetGroupMemberships } from './commands.ts'

const Message = UiSchema.TaggedEnum({ Moved: {}, Done: {} })

/** Shows the group of one instance, and moves it on a click. */
const Mover = Html.component({
	name: 'Mover',
	model: Schema.Null,
	message: Message,
	queries: { groups: { query: InstanceGroups, args: () => ({}) } },
}).make({
	init: () => null,
	update: {
		Moved: ($) =>
			$.run(
				SetGroupMemberships.make({
					updates: [{ instanceId: 'Survival', groupIds: ['farming'] }],
				}).pipe(Command.match({ onSuccess: Message.Done, onFailure: () => Message.Done() })),
			),
		Done: ($) => $.model,
	},
	view: (h) =>
		h.button
			.on('click', Message.Moved())
			.children(
				AsyncResult.isSuccess(h.queries.groups)
					? h.queries.groups.value.memberships['Survival']?.join()
					: '',
			),
})

it.effect('a move between groups shows at once, and goes back when it fails', () =>
	Effect.gen(function* () {
		const saving = yield* Deferred.make<void, ActionFailed>()
		const play = yield* HtmlPlay.make(
			Mover.pipe(
				Component.provide(
					Layer.mergeAll(
						InstanceGroups.toLayer(
							Effect.succeed(() =>
								Stream.concat(
									Stream.make({ groups: [], memberships: { Survival: ['building'] } }),
									Stream.never,
								),
							),
						),
						SetGroupMemberships.toLayer(Effect.succeed(() => Deferred.await(saving))),
					),
				),
			),
			{},
		)
		const group = play.expect(Locator.tag('button'))
		yield* group.toHaveText('building')
		yield* play.click(Locator.tag('button'))
		yield* group.toHaveText('farming')
		yield* Deferred.fail(saving, new ActionFailed({ reason: 'The disk is full' }))
		yield* group.toHaveText('building')
	}).pipe(Effect.provide(TestHost.layer())),
)

it.effect('a delete the engine refuses fails with its reason, not as a crash', () =>
	Effect.gen(function* () {
		const remove = yield* RemoveInstance
		expect(yield* Effect.exit(remove({ instanceId: 'Survival' }))).toEqual(
			Exit.fail(new ActionFailed({ reason: 'Stop this instance before you delete it.' })),
		)
	}).pipe(
		Effect.provide(
			RemoveInstance.layer.pipe(
				Layer.provide(
					Layer.succeed(
						Engine,
						explaining('app', {
							RemoveInstance: () => Effect.die('Stop this instance before you delete it.'),
						} as Partial<Engine['Service']> as Engine['Service']),
					),
				),
			),
		),
		// The handler uses none of the services a running App adds.
		Effect.provideContext(Context.empty() as Context.Context<Command.FrameworkService>),
	),
)

it.effect(
	'joining a server whose first look is refused fails with the reason, not as a crash',
	() =>
		Effect.gen(function* () {
			const join = yield* JoinHostedServer
			expect(yield* Effect.flip(join({ serverId: 'survival' }))).toMatchObject({
				_tag: 'ActionFailed',
				reason: 'The database is locked.',
			})
		}).pipe(
			Effect.provide(
				JoinHostedServer.layer.pipe(
					Layer.provide(
						Layer.mergeAll(
							Layer.mock(Engine)({}),
							Layer.mock(Cores)({}),
							Layer.succeed(Desktop, {
								WatchAccount: () => Stream.die('The database is locked.'),
							} as Partial<Desktop['Service']> as Desktop['Service']),
						),
					),
				),
			),
			// The handler uses none of the services a running App adds.
			Effect.provideContext(Context.empty() as Context.Context<Command.FrameworkService>),
		),
)
