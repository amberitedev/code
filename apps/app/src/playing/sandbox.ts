import type { Desktop } from '@amberite/client-runtime/desktop'
import type { Engine } from '@amberite/client-runtime/engine'
import * as Effect from 'effect/Effect'
import * as Stream from 'effect/Stream'

/** Whether a warning about unknown files offers the sandbox: the App's is off, and can run here. */
export const offersSandbox = Effect.fn('Sandbox.offers')(function* (desktop: Desktop['Service']) {
	const settings = yield* desktop.GetClientSettings()
	return (
		settings.featureFlags['sandbox_install_ctas'] === true &&
		settings.sandbox.mode === 'never' &&
		(yield* desktop.GetSandboxUnavailableReason()) === null
	)
})

/** Turns the sandbox on for an instance whose install just started, once it exists. */
export const enableSandbox = (engine: Engine['Service'], instanceId: string) =>
	engine.WatchInstances().pipe(
		Stream.flatMap((all) => Stream.fromIterable(all.filter(({ id }) => id === instanceId))),
		Stream.take(1),
		Stream.runForEach((instance) =>
			engine.EditInstance({
				id: instanceId,
				update: { sandbox: { ...instance.sandbox, mode: 'unrecognized' } },
			}),
		),
		Effect.timeout('1 minute'),
	)
