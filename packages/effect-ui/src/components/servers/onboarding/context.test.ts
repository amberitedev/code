import { Effect, Fiber } from 'effect'
import { AtomRegistry } from 'effect/reactivity'
import { describe, expect, it } from 'vite-plus/test'

import {
	openServerOnboarding,
	ServerOnboardingFlowKey,
	serverOnboardingHelpers,
} from './context.ts'

describe('ServerOnboardingFlow', () => {
	it('opens a request, coalesces concurrent open calls, and resolves on markShown while keeping request', async () => {
		const registry = AtomRegistry.make()
		const run = <A, E>(effect: Effect.Effect<A, E, AtomRegistry.AtomRegistry>) =>
			effect.pipe(Effect.provideService(AtomRegistry.AtomRegistry, registry))

		const first = Effect.runFork(
			run(openServerOnboarding({ serverId: 'srv-1', siteUrl: 'https://modrinth.com' })),
		)
		const second = Effect.runFork(
			run(openServerOnboarding({ serverId: 'srv-2', siteUrl: 'https://modrinth.com' })),
		)

		expect(registry.get(ServerOnboardingFlowKey.atom).request?.serverId).toBe('srv-1')
		expect(registry.get(ServerOnboardingFlowKey.atom).status).toBe('opening')

		serverOnboardingHelpers.markShown(registry)

		await Effect.runPromise(Fiber.join(first))
		await Effect.runPromise(Fiber.join(second))

		expect(registry.get(ServerOnboardingFlowKey.atom).request?.serverId).toBe('srv-1')
		expect(registry.get(ServerOnboardingFlowKey.atom).status).toBe('shown')

		serverOnboardingHelpers.setInviteActive(registry, true)
		expect(registry.get(ServerOnboardingFlowKey.atom).inviteActive).toBe(true)

		serverOnboardingHelpers.clear(registry)
		expect(registry.get(ServerOnboardingFlowKey.atom).request).toBeNull()
		expect(registry.get(ServerOnboardingFlowKey.atom).inviteActive).toBe(false)
	})

	it('rejects waiters and clears state when fail is called', async () => {
		const registry = AtomRegistry.make()
		const run = <A, E>(effect: Effect.Effect<A, E, AtomRegistry.AtomRegistry>) =>
			effect.pipe(Effect.provideService(AtomRegistry.AtomRegistry, registry))

		const fiber = Effect.runFork(
			run(openServerOnboarding({ serverId: 'srv-1', siteUrl: 'https://modrinth.com' })),
		)
		const boom = new Error('could not open')
		serverOnboardingHelpers.fail(registry, boom)

		const exit = await Effect.runPromiseExit(Fiber.join(fiber))
		expect(exit._tag).toBe('Failure')
		if (exit._tag === 'Failure') {
			const reason = exit.cause.reasons[0]
			expect(reason?._tag).toBe('Fail')
			if (reason?._tag === 'Fail') {
				expect(reason.error).toBe(boom)
			}
		}
		expect(registry.get(ServerOnboardingFlowKey.atom).request).toBeNull()
	})
})
