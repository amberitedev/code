import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'

export const FOCUSED_BACKUP_HIGHLIGHT_MS = 5_000
export const FOCUSED_BACKUP_HIGHLIGHT_DURATION = '5 seconds' as const

export const FocusedBackupState = Schema.Struct({
	highlightedBackupId: Schema.NullOr(Schema.String),
	handledBackupId: Schema.NullOr(Schema.String),
})
export type FocusedBackupState = typeof FocusedBackupState.Type

export const initialFocusedBackupState: FocusedBackupState = {
	highlightedBackupId: null,
	handledBackupId: null,
}

export function clearFocusedBackupHighlight(state: FocusedBackupState): FocusedBackupState {
	return state.highlightedBackupId === null ? state : { ...state, highlightedBackupId: null }
}

/**
 * Reconciles the `?backup=` route param against the loaded backup ids. Returns `focusedId` when
 * a new backup should be highlighted (for 5s) and scrolled into view.
 */
export function resolveFocusedBackup(
	state: FocusedBackupState,
	focusedBackupId: string | null | undefined,
	backupIds: ReadonlyArray<string>,
): {
	readonly state: FocusedBackupState
	readonly focusedId: string | null
} {
	if (!focusedBackupId) {
		return { state: initialFocusedBackupState, focusedId: null }
	}
	if (focusedBackupId === state.handledBackupId || !backupIds.includes(focusedBackupId)) {
		return { state, focusedId: null }
	}
	return {
		state: { highlightedBackupId: focusedBackupId, handledBackupId: focusedBackupId },
		focusedId: focusedBackupId,
	}
}

/** Scrolls the first visible `[data-backup-id="..."]` element into view after the next paint. */
export const scrollBackupIntoView = (backupId: string): Effect.Effect<void> =>
	Effect.callback<void>((resume) => {
		if (typeof document === 'undefined') {
			resume(Effect.void)
			return
		}
		const frame = requestAnimationFrame(() => {
			const target = [
				...document.querySelectorAll(`[data-backup-id="${CSS.escape(backupId)}"]`),
			].find((element) => element.getClientRects().length > 0)
			target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
			resume(Effect.void)
		})
		return Effect.sync(() => cancelAnimationFrame(frame))
	})
