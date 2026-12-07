import { Duration, Effect, Stream } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { Subscription, UiAtom } from 'effect/ui'

/**
 * The App's loading state: the old `LoadingStateProvider`. The bar runs while any load holds a
 * token, unless the host turned it off (the App does during its splash screen).
 */
export interface LoadingStateValue {
	readonly tokens: ReadonlyArray<symbol>
	readonly barEnabled: boolean
}

/** How the loading state changes: the old provider's `begin`, `end` and `setEnabled`. */
export type LoadingChange =
	| { readonly _tag: 'Began'; readonly token: symbol }
	| { readonly _tag: 'Ended'; readonly token: symbol }
	| { readonly _tag: 'Enabled'; readonly enabled: boolean }

/** The next state. Ending a token twice, or one never begun, changes nothing. */
export const applyLoadingChange = (
	state: LoadingStateValue,
	change: LoadingChange,
): LoadingStateValue => {
	switch (change._tag) {
		case 'Began':
			return { ...state, tokens: [...state.tokens, change.token] }
		case 'Ended':
			return state.tokens.includes(change.token)
				? { ...state, tokens: state.tokens.filter((token) => token !== change.token) }
				: state
		case 'Enabled':
			return state.barEnabled === change.enabled ? state : { ...state, barEnabled: change.enabled }
	}
}

/** Whether any load token is active: the old `LoadingStateProvider.pending`. */
export const isLoadingPending = ({ tokens }: LoadingStateValue) => tokens.length > 0

/** Whether the bar shows: the old `LoadingBar`'s `pending && barEnabled`. */
export const loadingBarActive = ({ tokens, barEnabled }: LoadingStateValue) =>
	tokens.length > 0 && barEnabled

const state = Atom.make<LoadingStateValue>({ tokens: [], barEnabled: true }).pipe(Atom.keepAlive)

export const loadingStateAtom = Atom.writable(
	(get) => get(state),
	(ctx, change: LoadingChange) => ctx.set(state, applyLoadingChange(ctx.get(state), change)),
).pipe(Atom.keepAlive)

/** Read with `reads: { loading: LoadingState }`; `LoadingState.set(change)` writes it. */
export const LoadingState = UiAtom.share(loadingStateAtom, { name: 'LoadingState' })

/**
 * Holds a load token while `effect` runs: the old `begin()`, then `end(token)` once it is done, in
 * a Command's body.
 */
export const withLoading = <A, E, R>(name: string, effect: Effect.Effect<A, E, R>) =>
	Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
		Effect.acquireUseRelease(
			Effect.sync(() => {
				const token = Symbol(name)
				registry.set(loadingStateAtom, { _tag: 'Began', token })
				return token
			}),
			() => effect,
			(token) => Effect.sync(() => registry.set(loadingStateAtom, { _tag: 'Ended', token })),
		),
	)

/**
 * Holds a load token while the Subscription runs: `useLoadingBarToken(pending)` is
 * `subscriptions: ({ model }) => [model.pending && holdLoading('page')]`.
 */
export const holdLoading = (name: string) =>
	Subscription.make(name, Stream.fromEffectDrain(withLoading(name, Effect.never)))

/**
 * Fires a synthetic load token that auto-releases after `durationMs` (default 500ms), for manual
 * refresh buttons (`LoadingStateProvider.beginManual`).
 */
export const beginManualLoading = (durationMs = 500) =>
	withLoading('manual', Effect.sleep(Duration.millis(durationMs)))

/** Toggles the loading bar at the host level (`LoadingStateProvider.setEnabled`). */
export const setLoadingBarEnabled = (enabled: boolean) =>
	LoadingState.set({ _tag: 'Enabled', enabled })
