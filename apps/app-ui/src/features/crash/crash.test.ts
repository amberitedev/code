import { Effect, Layer, Schema, type Scope } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlPlay } from 'effect/ui/html/testing'
import { Locator, TestHost } from 'effect/ui/testing'
import { expect, it, vi } from 'vite-plus/test'

import { AppVersion, crashablePage } from './index.ts'

let broken = true

/** A page that throws while it starts, until the test fixes it. */
const Page = Html.component({ name: 'Page', model: Schema.Null, message: Schema.Never }).make({
	init: () => {
		if (broken) throw new Error('No servers list')
		return null
	},
	update: ($) => $.model,
	view: (h) => h.p('Servers'),
})

const LazyPage = Component.lazy('Page', () => Promise.resolve(Page))

const Message = UiSchema.TaggedEnum({ RetriedPage: {} })

/** The App's page area: the page, keyed by the generation "Try again" bumps. */
const Root = Html.component({ name: 'Root', model: Schema.Number, message: Message })
	.make({
		init: () => 0,
		update: { RetriedPage: ($) => $.model + 1 },
		view: (h, generation) =>
			h.div(
				LazyPage(
					h,
					crashablePage(h, {
						generation,
						route: '/hosting/manage/',
						retried: Message.RetriedPage(),
					}),
				),
			),
	})
	.pipe(Component.provide(AppVersion.toLayer(() => Effect.succeed('1.2.3'))))

const run = <A, E>(
	effect: Effect.Effect<A, E, TestHost.TestHost | AtomRegistry.AtomRegistry | Scope.Scope>,
) =>
	Effect.runPromise(
		effect.pipe(
			Effect.scoped,
			Effect.provide(AtomRegistry.layer.pipe(Layer.provideMerge(TestHost.layer()))),
		),
	)

it('a page that cannot show is covered by the crash screen, and "Try again" builds it again', () =>
	run(
		Effect.gen(function* () {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
			const play = yield* HtmlPlay.make(Root, {})
			yield* play.expect(Locator.text('Something broke')).toHaveText('Something broke')
			expect(play.root.text()).toContain('Something brokeNo servers list')
			expect(play.root.text()).toContain(
				'Amberite 1.2.3\nRoute: /hosting/manage/\nSource: page\nError: No servers list',
			)
			expect(logged).toHaveBeenCalledWith('[crash] page', new Error('No servers list'))

			broken = false
			yield* play.click('Try again')
			yield* play.expect(Locator.text('Servers')).toHaveText('Servers')
			yield* play.expect(Locator.text('Something broke')).toBeAbsent()
			logged.mockRestore()
		}),
	))
