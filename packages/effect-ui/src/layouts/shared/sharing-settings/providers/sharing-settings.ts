import { Context, type Effect, Schema } from 'effect'
import { Atom } from 'effect/reactivity'
import { Command, UiAtom } from 'effect/ui'

import type { SharingInvite } from '../types.ts'

export interface SharingSettingsState {
	readonly targetKey: string | null
	readonly invites: ReadonlyArray<SharingInvite>
	readonly loading: boolean
	readonly error: unknown
	readonly busy: boolean
}

export const initialSharingSettingsState: SharingSettingsState = {
	targetKey: null,
	invites: [],
	loading: false,
	error: null,
	busy: false,
}

export const sharingSettingsStateAtom = Atom.make<SharingSettingsState>(
	initialSharingSettingsState,
).pipe(Atom.keepAlive)

/** Shared sharing-settings snapshot (`provideSharingSettings` / `injectSharingSettings`). */
export const SharingSettingsStateKey = UiAtom.share(sharingSettingsStateAtom, {
	name: 'SharingSettingsState',
})

export interface SharingSettingsContext {
	readonly refresh: Effect.Effect<void>
	readonly revokeInvite: (inviteId: string, targetKey: string) => Effect.Effect<void>
	readonly unpublish: (targetKey: string) => Effect.Effect<void>
	readonly onError: (error: unknown) => Effect.Effect<void>
}

export class SharingSettings extends Context.Service<SharingSettings, SharingSettingsContext>()(
	'ui/SharingSettings',
) {}

export class RefreshSharingSettings extends Command.Service<RefreshSharingSettings>()(
	'ui/sharing-settings/Refresh',
	{},
) {}

export class RevokeSharingInvite extends Command.Service<RevokeSharingInvite>()(
	'ui/sharing-settings/RevokeInvite',
	{ args: { inviteId: Schema.String, targetKey: Schema.String } },
) {}

export class UnpublishSharedTarget extends Command.Service<UnpublishSharedTarget>()(
	'ui/sharing-settings/Unpublish',
	{ args: { targetKey: Schema.String } },
) {}
