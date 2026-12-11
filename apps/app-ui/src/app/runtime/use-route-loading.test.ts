import { loadingStateAtom } from '@amberite/effect-ui/providers/loading-state'
import { Effect, Layer, type Scope } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { TestClock } from 'effect/testing'
import { Router } from 'effect/ui'
import { HtmlPlay } from 'effect/ui/html/testing'
import { TestHost } from 'effect/ui/testing'
import { expect, it } from 'vite-plus/test'

import { AppRoute } from '../../routes.ts'
import { HistoryNavigation, RouteLoading } from './use-route-loading.ts'

const run = <A, E>(
	effect: Effect.Effect<
		A,
		E,
		TestHost.TestHost | AtomRegistry.AtomRegistry | Router.Router | Scope.Scope
	>,
) =>
	Effect.runPromise(
		effect.pipe(
			Effect.scoped,
			Effect.provide(
				Layer.mergeAll(
					AtomRegistry.layer,
					Router.memory({ routes: AppRoute, url: AppRoute.Servers.href() }),
				).pipe(Layer.provideMerge(TestHost.layer())),
			),
			Effect.provide(TestClock.layer()),
		),
	)

/** Mounts the route loading as the App does, with the bar off for the splash screen. */
const mount = Effect.gen(function* () {
	const registry = yield* AtomRegistry.AtomRegistry
	registry.set(loadingStateAtom, { _tag: 'Enabled', enabled: false })
	yield* HtmlPlay.make(RouteLoading, Router.props(AppRoute))
	const router = yield* Router.Router
	const navigate = (href: string) => Effect.andThen(router.navigate(href), TestHost.settle)
	return {
		router,
		navigate,
		loading: () => registry.get(loadingStateAtom),
		history: () => registry.get(HistoryNavigation.atom),
	}
})

it('the first load holds the bar off, then turns it on once it ends', () =>
	run(
		Effect.gen(function* () {
			const { loading } = yield* mount
			expect(loading()).toMatchObject({ barEnabled: false })
			expect(loading().tokens).toHaveLength(1)

			yield* TestClock.adjust('100 millis')
			yield* TestHost.settle
			expect(loading()).toMatchObject({ tokens: [], barEnabled: true })
		}),
	))

it('a navigation runs the bar until 100ms after it', () =>
	run(
		Effect.gen(function* () {
			const { loading, navigate } = yield* mount
			yield* TestClock.adjust('100 millis')
			yield* TestHost.settle

			yield* navigate(AppRoute.Skins.href())
			expect(loading().tokens).toHaveLength(1)
			yield* TestClock.adjust('99 millis')
			expect(loading().tokens).toHaveLength(1)
			yield* TestClock.adjust('1 millis')
			yield* TestHost.settle
			expect(loading().tokens).toHaveLength(0)
		}),
	))

it('a navigation before the last settles keeps the bar to 100ms after the new one', () =>
	run(
		Effect.gen(function* () {
			const { loading, navigate } = yield* mount
			yield* TestClock.adjust('100 millis')
			yield* TestHost.settle

			yield* navigate(AppRoute.Skins.href())
			yield* TestClock.adjust('60 millis')
			yield* navigate(AppRoute.Screenshots.href())
			yield* TestClock.adjust('60 millis')
			yield* TestHost.settle
			expect(loading().tokens).toHaveLength(1)
			yield* TestClock.adjust('40 millis')
			yield* TestHost.settle
			expect(loading().tokens).toHaveLength(0)
		}),
	))

it('following a link to the current page starts no load', () =>
	run(
		Effect.gen(function* () {
			const { loading, navigate } = yield* mount
			yield* TestClock.adjust('100 millis')
			yield* TestHost.settle

			yield* navigate(AppRoute.Servers.href())
			expect(loading().tokens).toHaveLength(0)
		}),
	))

it('the title bar can go back after a navigation, and forward after going back', () =>
	run(
		Effect.gen(function* () {
			const { history, navigate, router } = yield* mount
			expect(history()).toEqual({ canNavigateBack: false, canNavigateForward: false })

			yield* navigate(AppRoute.Skins.href())
			expect(history()).toEqual({ canNavigateBack: true, canNavigateForward: false })

			yield* Effect.andThen(router.back, TestHost.settle)
			expect(history()).toEqual({ canNavigateBack: false, canNavigateForward: true })

			yield* navigate(AppRoute.Screenshots.href())
			expect(history()).toEqual({ canNavigateBack: true, canNavigateForward: false })
		}),
	))
