import { Effect, Schema } from 'effect'
import { Atom, AtomRegistry } from 'effect/reactivity'
import { UiAtom, UiSchema } from 'effect/ui'

export interface InstanceLaunchState {
	/** Instances launching now. */
	readonly starting: ReadonlyArray<string>
	/** Shared-update checks running, per instance. */
	readonly previewChecks: Readonly<Record<string, number>>
}

export const LaunchChange = UiSchema.TaggedEnum({
	StartedLaunch: { instanceId: Schema.String },
	EndedLaunch: { instanceId: Schema.String },
	StartedPreviewCheck: { instanceId: Schema.String },
	EndedPreviewCheck: { instanceId: Schema.String },
})
export type LaunchChange = typeof LaunchChange.Type

export const applyLaunchChange = (
	state: InstanceLaunchState,
	change: LaunchChange,
): InstanceLaunchState => {
	const checks = (instanceId: string, by: number) => {
		const { [instanceId]: current = 0, ...rest } = state.previewChecks
		const next = current + by
		return { ...state, previewChecks: next > 0 ? { ...rest, [instanceId]: next } : rest }
	}
	return LaunchChange.match(change, {
		StartedLaunch: ({ instanceId }) => ({ ...state, starting: [...state.starting, instanceId] }),
		EndedLaunch: ({ instanceId }) => ({
			...state,
			starting: state.starting.filter((id) => id !== instanceId),
		}),
		StartedPreviewCheck: ({ instanceId }) => checks(instanceId, 1),
		EndedPreviewCheck: ({ instanceId }) => checks(instanceId, -1),
	})
}

const state = Atom.make<InstanceLaunchState>({ starting: [], previewChecks: {} }).pipe(
	Atom.keepAlive,
)

/** Which instances are launching or checking for shared updates. Writes take a `LaunchChange`. */
export const launchStateAtom = Atom.writable(
	(get) => get(state),
	(ctx, change: LaunchChange) => ctx.set(state, applyLaunchChange(ctx.get(state), change)),
).pipe(Atom.keepAlive)

/** The launch state as a shared key: `reads: { launch: InstanceLaunch }`. */
export const InstanceLaunch = UiAtom.share(launchStateAtom, { name: 'InstanceLaunch' })

export const isStarting = (launch: InstanceLaunchState, instanceId: string) =>
	launch.starting.includes(instanceId)

export const isCheckingPreview = (launch: InstanceLaunchState, instanceId: string) =>
	(launch.previewChecks[instanceId] ?? 0) > 0

/**
 * Runs `launch` unless the instance is launching already, in which case it does nothing. For a
 * Command.Service body, whose layer has the window's `AtomRegistry`.
 */
export const runLaunch = <E, R>(instanceId: string, launch: Effect.Effect<void, E, R>) =>
	Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
		isStarting(registry.get(launchStateAtom), instanceId)
			? Effect.void
			: Effect.acquireUseRelease(
					Effect.sync(() =>
						registry.set(launchStateAtom, LaunchChange.StartedLaunch({ instanceId })),
					),
					() => launch,
					() =>
						Effect.sync(() =>
							registry.set(launchStateAtom, LaunchChange.EndedLaunch({ instanceId })),
						),
				),
	)

/** Runs `check`, counting it as a shared-update check of the instance while it runs. */
export const runPreviewCheck = <A, E, R>(instanceId: string, check: Effect.Effect<A, E, R>) =>
	Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
		Effect.acquireUseRelease(
			Effect.sync(() =>
				registry.set(launchStateAtom, LaunchChange.StartedPreviewCheck({ instanceId })),
			),
			() => check,
			() =>
				Effect.sync(() =>
					registry.set(launchStateAtom, LaunchChange.EndedPreviewCheck({ instanceId })),
				),
		),
	)
