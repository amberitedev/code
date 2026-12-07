import { Effect, Layer, Schema, type Scope } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'
import { HtmlPlay } from 'effect/ui/html/testing'
import { TestHost } from 'effect/ui/testing'
import { expect, it } from 'vite-plus/test'

import { breadcrumbsAtom } from './context.ts'
import { breadcrumbServerId, useBreadcrumb, useRootBreadcrumb } from './use-breadcrumb.ts'

const Message = UiSchema.TaggedEnum({ LoadedName: {}, ClickedOther: {} })

/** A server's panel, as the server layout declares its crumbs: Servers, then the server. */
const ServerPanel = Html.component({
	name: 'ServerPanel',
	model: Schema.Struct({ id: Schema.String, name: Schema.String }),
	message: Message,
}).make({
	init: () => ({ id: 'survival', name: 'Loading' }),
	update: {
		LoadedName: ($) => $.evolve({ name: 'Survival' }),
		ClickedOther: ($) => $.evolve({ id: 'creative', name: 'Creative' }),
	},
	subscriptions: ({ model }) => [
		...useRootBreadcrumb({ slot: 'root', id: 'servers', label: 'Servers' }),
		...useBreadcrumb(
			{ slot: 'server', id: `server:${model.id}`, label: model.name },
			{ parent: 'root' },
		),
	],
	view: (h) =>
		h.div(
			h.button.on('click', Message.LoadedName()).children('Load'),
			h.button.on('click', Message.ClickedOther()).children('Other'),
		),
})

const run = <A, E>(
	effect: Effect.Effect<A, E, TestHost.TestHost | AtomRegistry.AtomRegistry | Scope.Scope>,
) =>
	Effect.runPromise(
		effect.pipe(
			Effect.scoped,
			Effect.provide(AtomRegistry.layer.pipe(Layer.provideMerge(TestHost.layer()))),
		),
	)

it("a page's crumbs show when it mounts, and follow its label and id", () =>
	run(
		Effect.gen(function* () {
			const registry = yield* AtomRegistry.AtomRegistry
			const trail = () => registry.get(breadcrumbsAtom).map(({ id, label }) => `${id} ${label}`)
			// A tab crumb from the page before, which the server's own crumb replaces.
			registry.set(breadcrumbsAtom, {
				_tag: 'Reset',
				crumb: { slot: 'tab', id: 'tab:files', label: 'Files' },
			})

			const play = yield* HtmlPlay.make(ServerPanel, {})
			expect(trail()).toEqual(['servers Servers', 'server:survival Loading'])
			expect(breadcrumbServerId(registry.get(breadcrumbsAtom))).toBe('survival')

			registry.set(breadcrumbsAtom, {
				_tag: 'Pushed',
				crumb: { slot: 'tab', id: 'tab:files', label: 'Files' },
			})
			yield* play.click('Load')
			expect(trail()).toEqual(['servers Servers', 'server:survival Survival', 'tab:files Files'])

			yield* play.click('Other')
			expect(trail()).toEqual(['servers Servers', 'server:creative Creative'])
		}),
	))
