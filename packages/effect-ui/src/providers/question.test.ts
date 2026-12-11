import { Effect, Fiber, Layer, Schema, type Scope } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlLocator, HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'
import { expect, it } from 'vite-plus/test'

import { makeQuestion } from './question.ts'

const eula = makeQuestion<string, boolean>('TestEula', false)

class AskEula extends Command.Service<AskEula>()('test/AskEula', {
	args: { url: Schema.String },
	success: Schema.Boolean,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			eula.asker,
			(ask) =>
				({ url }) =>
					ask(url),
		),
	)
}

const CallerMessage = UiSchema.TaggedEnum({
	ClickedCreate: {},
	AnsweredEula: { accepted: Schema.Boolean },
})

/** Asks for the EULA the way a page creating a server does, and shows the answer. */
const Caller = Html.component({
	name: 'Caller',
	model: Schema.String,
	message: CallerMessage,
}).make({
	init: () => 'unasked',
	update: {
		ClickedCreate: ($) =>
			$.run(
				AskEula.make({ url: 'https://eula.test' }).pipe(
					Command.map((accepted) => CallerMessage.AnsweredEula({ accepted })),
				),
			),
		AnsweredEula: (_, { accepted }) => (accepted ? 'accepted' : 'declined'),
	},
	view: (h, answer) =>
		h.div(h.button.on('click', CallerMessage.ClickedCreate()).children('Create'), h.p(answer)),
})

const ModalMessage = UiSchema.TaggedEnum({ ClickedAccept: {} })

/** A stand-in for the root's EULA modal: shown while asked, answers through the shared value. */
const FakeEulaModal = Html.component({
	name: 'FakeEulaModal',
	model: Schema.Null,
	message: ModalMessage,
	reads: { eula: eula.Key },
}).make({
	init: () => null,
	update: { ClickedAccept: ($) => $.run(eula.answer($.reads.eula, true)) },
	view: (h) =>
		h.reads.eula._tag === 'Asking'
			? h.div(
					h.span(h.reads.eula.request),
					h.button.on('click', ModalMessage.ClickedAccept()).children('Accept'),
				)
			: h.div(),
})

const RootMessage = UiSchema.TaggedEnum({ ClickedLeave: {} })

const Root = Html.component({
	name: 'Root',
	model: Schema.Struct({ callerShown: Schema.Boolean }),
	message: RootMessage,
})
	.make({
		init: () => ({ callerShown: true }),
		update: { ClickedLeave: ($) => $.evolve({ callerShown: false }) },
		view: (h, { callerShown }) =>
			h.div(
				callerShown && Caller(h, {}),
				h.button.on('click', RootMessage.ClickedLeave()).children('Leave'),
				FakeEulaModal(h, {}),
			),
	})
	.pipe(Component.provide(AskEula.layer))

const accept = HtmlLocator.role('button', { name: 'Accept' })

const run = <A, E>(
	effect: Effect.Effect<A, E, TestHost.TestHost | AtomRegistry.AtomRegistry | Scope.Scope>,
) =>
	Effect.runPromise(
		effect.pipe(
			Effect.scoped,
			Effect.provide(AtomRegistry.layer.pipe(Layer.provideMerge(TestHost.layer()))),
		),
	)

it("a caller's Command waits for the modal's answer", () =>
	run(
		Effect.gen(function* () {
			const play = yield* HtmlPlay.make(Root, {})
			yield* play.expect(accept).toBeAbsent()
			yield* play.click('Create')
			yield* play.expect(Locator.text('https://eula.test')).toHaveText('https://eula.test')
			yield* play.expect(Locator.text('unasked')).toHaveText('unasked')

			yield* play.click(accept)
			yield* play.expect(Locator.text('accepted')).toHaveText('accepted')
			yield* play.expect(accept).toBeAbsent()
		}),
	))

it('a caller that leaves takes its question back, which closes the modal', () =>
	run(
		Effect.gen(function* () {
			const play = yield* HtmlPlay.make(Root, {})
			yield* play.click('Create')
			yield* play.expect(accept).toHaveText('Accept')
			yield* play.click('Leave')
			yield* play.expect(accept).toBeAbsent()
		}),
	))

it('a new question dismisses the open one', () =>
	run(
		Effect.gen(function* () {
			const ask = yield* eula.asker
			const first = yield* Effect.forkChild(ask('https://first.test'), { startImmediately: true })
			const second = yield* Effect.forkChild(ask('https://second.test'), { startImmediately: true })
			expect(yield* Fiber.join(first)).toBe(false)
			yield* Fiber.interrupt(second)
		}),
	))
