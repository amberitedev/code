import type { OnboardingChecklist } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Layer, Stream } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { Command, UiAtom } from 'effect/ui'

import { getOnboardingChecklist } from '../helpers/onboarding-checklist.ts'
import { useAppEvent } from '../composables/use-app-event.ts'

/** The checklist as far as the App has told us. `undefined` until it first answers. */
export const onboardingChecklistAtom = Atom.make<OnboardingChecklist | undefined>(undefined).pipe(
	Atom.keepAlive,
)

/** `injectOnboardingChecklist()`. Read it with `onboardingChecklistView`. */
export const OnboardingChecklistKey = UiAtom.share(onboardingChecklistAtom, {
	name: 'OnboardingChecklist',
})

/** The old context's computed fields. */
export const onboardingChecklistView = (checklist: OnboardingChecklist | undefined) => ({
	hasCreatedInstance: checklist?.has_created_instance ?? false,
	hasLoggedIntoMinecraft: checklist?.has_logged_into_minecraft ?? false,
	hasLoggedIntoModrinth: checklist?.has_logged_into_modrinth ?? false,
	isReady: checklist !== undefined,
	showChecklist: checklist?.show_checklist ?? false,
})

/** Merges a newer checklist: a step once done stays done, and a hidden checklist stays hidden. */
export const applyChecklist = (
	current: OnboardingChecklist | undefined,
	next: OnboardingChecklist,
): OnboardingChecklist => ({
	has_created_instance: (current?.has_created_instance ?? false) || next.has_created_instance,
	has_logged_into_minecraft:
		(current?.has_logged_into_minecraft ?? false) || next.has_logged_into_minecraft,
	has_logged_into_modrinth:
		(current?.has_logged_into_modrinth ?? false) || next.has_logged_into_modrinth,
	show_checklist: (current?.show_checklist ?? true) && next.show_checklist,
})

/** The old provider's `initialize`: reads the checklist once. The root runs it on start. */
export class InitializeOnboardingChecklist extends Command.Service<InitializeOnboardingChecklist>()(
	'app/InitializeOnboardingChecklist',
	{ error: ApiCallError },
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const local = yield* Local
			const registry = yield* AtomRegistry.AtomRegistry
			return () =>
				getOnboardingChecklist.pipe(
					Effect.map((checklist) =>
						registry.update(onboardingChecklistAtom, (current) =>
							applyChecklist(current, checklist),
						),
					),
					Effect.provideService(Local, local),
				)
		}),
	)
}

/** Follows the App's checklist events for as long as the window lives. */
export const OnboardingChecklistLive = Layer.effectDiscard(
	Effect.gen(function* () {
		const registry = yield* AtomRegistry.AtomRegistry
		yield* useAppEvent('onboarding_checklist').pipe(
			Stream.runForEach((checklist) =>
				Effect.sync(() =>
					registry.update(onboardingChecklistAtom, (current) => applyChecklist(current, checklist)),
				),
			),
			Effect.forkScoped,
		)
	}),
)
