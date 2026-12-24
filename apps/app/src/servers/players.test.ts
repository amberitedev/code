import { Backend } from '@amberite/client-runtime/backend'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'

import { onCore } from '../playing/testInstance.ts'
import { ChangePlayer, EditPlayerLink } from './players.ts'

const at = { coreId: 'core', server: onCore('smp').server }

const Message = UiSchema.TaggedEnum({
	Invited: {},
	EditedLink: {},
	Ended: { text: Schema.String },
})
const answer = {
	onSuccess: () => Message.Ended({ text: 'done' }),
	onFailure: ({ reason }: { readonly reason: string }) => Message.Ended({ text: reason }),
}

/** Invites someone or edits the link of a server without a share, and shows how it ended. */
const Inviter = Html.component({
	name: 'Inviter',
	model: Schema.String,
	message: Message,
}).make({
	init: () => '',
	update: {
		Invited: ($) =>
			$.run(
				ChangePlayer.make({
					...at,
					user: { id: 'bob', username: 'Bob', displayName: null, avatarUrl: null },
					remove: false,
				}).pipe(Command.match(answer)),
			),
		EditedLink: ($) =>
			$.run(
				EditPlayerLink.make({ ...at, replaces: 'link', maxAge: 3600, maxUses: 1 }).pipe(
					Command.match(answer),
				),
			),
		Ended: (_, { text }) => text,
	},
	view: (h, model) =>
		h.div.children(
			h.button.on('click', Message.Invited()).children('Invite'),
			h.button.on('click', Message.EditedLink()).children('Edit link'),
			h.p.children(model),
		),
})

it.effect.each(['Invite', 'Edit link'])('%s fails while the server has no share', (button) =>
	Effect.gen(function* () {
		const play = yield* HtmlPlay.make(
			Inviter.pipe(
				Component.provide(
					Layer.mergeAll(ChangePlayer.layer, EditPlayerLink.layer).pipe(
						Layer.provide(Layer.succeed(Backend, {} as Backend['Service'])),
					),
				),
			),
			{},
		)
		yield* play.click(Locator.text(button))
		yield* play
			.expect(Locator.tag('p'))
			.toHaveText('This server is not shared yet. Try again in a moment.')
	}).pipe(Effect.provide(TestHost.layer())),
)
