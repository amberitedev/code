import { Schema } from 'effect'
import { Atom } from 'effect/reactivity'
import { UiAtom, UiSchema } from 'effect/ui'

import type {
	InvitePlayersInvitePayload,
	InvitePlayersUser,
} from '../invite-players-modal/types.ts'

export interface ServerInviteBinding {
	readonly header: string
	// PORT: packages/ui/src/components/sharing/invite-players-modal/invite-players-content.vue
	// narrows `props` once InvitePlayersContent is ported in UB38.
	readonly props: Record<string, unknown>
	readonly onInvite: (payload: InvitePlayersInvitePayload) => void
	readonly onCancel: (user: InvitePlayersUser) => void
}

/**
 * Lets a root-level modal take over the server play page's invite flow, so the invite players
 * content renders inside the modal that is already open instead of a second modal.
 */
export interface ServerInviteHandoffState {
	readonly requested: boolean
	readonly binding: ServerInviteBinding | null
	/** Set when the user still has to pick which server to invite players to. */
	readonly awaitingServer: boolean
}

export const initialServerInviteHandoffState: ServerInviteHandoffState = {
	requested: false,
	binding: null,
	awaitingServer: false,
}

const serverInviteBindingSchema = Schema.declare(
	(input: unknown): input is ServerInviteBinding => typeof input === 'object' && input !== null,
)

export const ServerInviteHandoffChange = UiSchema.TaggedEnum({
	Requested: {},
	Provided: { binding: serverInviteBindingSchema },
	Cancelled: {},
	SetAwaitingServer: { awaitingServer: Schema.Boolean },
})
export type ServerInviteHandoffChange = typeof ServerInviteHandoffChange.Type

export const applyServerInviteHandoffChange = (
	state: ServerInviteHandoffState,
	change: ServerInviteHandoffChange,
): ServerInviteHandoffState =>
	ServerInviteHandoffChange.match(change, {
		Requested: () => ({
			...state,
			requested: true,
			binding: null,
		}),
		Provided: ({ binding }) => (state.requested ? { ...state, binding } : state),
		Cancelled: () => ({
			...state,
			requested: false,
			binding: null,
		}),
		SetAwaitingServer: ({ awaitingServer }) => ({
			...state,
			awaitingServer,
		}),
	})

const state = Atom.make<ServerInviteHandoffState>(initialServerInviteHandoffState).pipe(
	Atom.keepAlive,
)

export const serverInviteHandoffAtom = Atom.writable(
	(get) => get(state),
	(ctx, change: ServerInviteHandoffChange) =>
		ctx.set(state, applyServerInviteHandoffChange(ctx.get(state), change)),
).pipe(Atom.keepAlive)

/** Shared invite handoff state (`provideServerInviteHandoff` / `injectServerInviteHandoff`). */
export const ServerInviteHandoffKey = UiAtom.share(serverInviteHandoffAtom, {
	name: 'ServerInviteHandoff',
})
