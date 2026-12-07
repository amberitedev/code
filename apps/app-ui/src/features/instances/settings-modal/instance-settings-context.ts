import type { GameInstance } from '../../../helpers/types.ts'

/**
 * What `InstanceSettingsModal` shares with its tabs, the old `provideInstanceSettings` value: the
 * modal gives it as `shares.value`, and each tab reads it with `reads: { settings: InstanceSettingsModal }`.
 */
export interface InstanceSettingsContext {
	readonly instance: GameInstance
	readonly offline: boolean
	readonly isMinecraftServer: boolean
}

/**
 * The messages a tab sends the modal with `$.send(InstanceSettingsModal, ...)`, for the old
 * context's `onUnlinked` and `closeModal` callbacks. The modal adds these fields to its message
 * enum and lists the names in `shares.receives`. What `closeModal(onAfterClose)` ran after the
 * close is the modal's to do on its `AfterHide`.
 */
export const instanceSettingsReceives = {
	UnlinkedInstance: {},
	RequestedCloseModal: {},
}
