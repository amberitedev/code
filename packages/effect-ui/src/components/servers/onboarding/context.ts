import { Effect, Schema } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { Command, UiAtom, UiSchema } from 'effect/ui'

export const ServerOnboardingProject = Schema.Struct({
	projectId: Schema.String,
	versionId: Schema.String,
	name: Schema.String,
	iconUrl: Schema.optional(Schema.String),
	contentType: Schema.optional(Schema.String),
})
export type ServerOnboardingProject = typeof ServerOnboardingProject.Type

export const ServerOnboardingRequest = Schema.Struct({
	serverId: Schema.String,
	siteUrl: Schema.String,
	project: Schema.optional(ServerOnboardingProject),
	backToBrowse: Schema.optional(Schema.Boolean),
})
export type ServerOnboardingRequest = typeof ServerOnboardingRequest.Type

export type ServerOnboardingFlowStatus = 'idle' | 'opening' | 'shown' | 'failed'

export interface ServerOnboardingFlowState {
	readonly id: number
	readonly status: ServerOnboardingFlowStatus
	readonly request: ServerOnboardingRequest | null
	readonly inviteActive: boolean
	readonly error?: unknown
}

const IDLE_STATE: ServerOnboardingFlowState = {
	id: 0,
	status: 'idle',
	request: null,
	inviteActive: false,
}

export const ServerOnboardingChange = UiSchema.TaggedEnum({
	MarkedShown: {},
	Failed: { error: Schema.Unknown },
	Cleared: {},
	SetInviteActive: { active: Schema.Boolean },
})
export type ServerOnboardingChange = typeof ServerOnboardingChange.Type

export const applyServerOnboardingChange = (
	state: ServerOnboardingFlowState,
	change: ServerOnboardingChange,
): ServerOnboardingFlowState =>
	ServerOnboardingChange.match(change, {
		MarkedShown: () =>
			state.status === 'opening' ? { ...state, status: 'shown' as const } : state,
		Failed: ({ error }) => ({
			id: state.id,
			status: 'failed' as const,
			request: null,
			inviteActive: false,
			error,
		}),
		Cleared: () => IDLE_STATE,
		SetInviteActive: ({ active }) => ({ ...state, inviteActive: active }),
	})

const rawStateAtom = Atom.make<ServerOnboardingFlowState>(IDLE_STATE).pipe(Atom.keepAlive)

export const serverOnboardingFlowAtom = Atom.writable(
	(get) => get(rawStateAtom),
	(ctx, change: ServerOnboardingChange) => {
		const next = applyServerOnboardingChange(ctx.get(rawStateAtom), change)
		ctx.set(rawStateAtom, next)
		if (next.status === 'failed') {
			ctx.set(rawStateAtom, IDLE_STATE)
		}
	},
).pipe(Atom.keepAlive)

/**
 * Shared server onboarding flow state (`provideServerOnboardingFlow` / `injectServerOnboardingFlow`).
 * The root `ServerOnboardingModal` reads this to open and track the active onboarding request, and
 * updates it with `markServerOnboardingShown`, `failServerOnboarding`, `clearServerOnboarding`, or
 * `setServerOnboardingInviteActive`.
 */
export const ServerOnboardingFlowKey = UiAtom.share(serverOnboardingFlowAtom, {
	name: 'ServerOnboardingFlow',
})

let nextId = 0

/**
 * Opens the server onboarding modal for `request` and waits until the modal marks it shown
 * (or fails if `failServerOnboarding` is called). A concurrent call while one is already opening joins it.
 */
export const openServerOnboarding = (
	request: ServerOnboardingRequest,
): Effect.Effect<void, unknown, AtomRegistry.AtomRegistry> =>
	Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
		Effect.suspend(() => {
			const current = registry.get(rawStateAtom)
			const id = current.status === 'opening' ? current.id : ++nextId
			if (current.status !== 'opening') {
				registry.set(rawStateAtom, {
					id,
					status: 'opening',
					request,
					inviteActive: false,
				})
			}
			return Effect.callback<void, unknown>((resume) =>
				Effect.sync(
					registry.subscribe(
						rawStateAtom,
						(state) => {
							if (state.id !== id) {
								if (state.status === 'idle') resume(Effect.void)
								return
							}
							if (state.status === 'shown') resume(Effect.void)
							else if (state.status === 'failed') resume(Effect.fail(state.error))
						},
						{ immediate: true },
					),
				),
			)
		}),
	)

export class OpenServerOnboarding extends Command.Service<OpenServerOnboarding>()(
	'ui/servers/OpenServerOnboarding',
	{
		args: ServerOnboardingRequest,
		error: Schema.Unknown,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			AtomRegistry.AtomRegistry,
			(registry) => (request: ServerOnboardingRequest) =>
				openServerOnboarding(request).pipe(
					Effect.provideService(AtomRegistry.AtomRegistry, registry),
				),
		),
	)
}

export const markServerOnboardingShown = () =>
	ServerOnboardingFlowKey.set(ServerOnboardingChange.MarkedShown())

export const failServerOnboarding = (error: unknown) =>
	ServerOnboardingFlowKey.set(ServerOnboardingChange.Failed({ error }))

export const clearServerOnboarding = () =>
	ServerOnboardingFlowKey.set(ServerOnboardingChange.Cleared())

export const setServerOnboardingInviteActive = (active: boolean) =>
	ServerOnboardingFlowKey.set(ServerOnboardingChange.SetInviteActive({ active }))

/** Imperative helpers for tests and non-component Effect code sharing a registry. */
export const serverOnboardingHelpers = {
	markShown: (registry: AtomRegistry.AtomRegistry) => {
		registry.set(serverOnboardingFlowAtom, ServerOnboardingChange.MarkedShown())
	},
	fail: (registry: AtomRegistry.AtomRegistry, error: unknown) => {
		registry.set(serverOnboardingFlowAtom, ServerOnboardingChange.Failed({ error }))
	},
	clear: (registry: AtomRegistry.AtomRegistry) => {
		registry.set(serverOnboardingFlowAtom, ServerOnboardingChange.Cleared())
	},
	setInviteActive: (registry: AtomRegistry.AtomRegistry, active: boolean) => {
		registry.set(serverOnboardingFlowAtom, ServerOnboardingChange.SetInviteActive({ active }))
	},
}
