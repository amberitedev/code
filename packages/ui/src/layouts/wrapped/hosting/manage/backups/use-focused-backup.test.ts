import { expect, test } from 'vite-plus/test'

import {
	clearFocusedBackupHighlight,
	initialFocusedBackupState,
	resolveFocusedBackup,
} from './use-focused-backup.ts'

test('highlights a matching backup once and resets when query param clears', () => {
	const notFound = resolveFocusedBackup(initialFocusedBackupState, 'b2', ['b1'])
	expect(notFound.focusedId).toBeNull()
	expect(notFound.state.highlightedBackupId).toBeNull()

	const found = resolveFocusedBackup(notFound.state, 'b2', ['b1', 'b2'])
	expect(found.focusedId).toBe('b2')
	expect(found.state.highlightedBackupId).toBe('b2')

	const repeat = resolveFocusedBackup(found.state, 'b2', ['b1', 'b2'])
	expect(repeat.focusedId).toBeNull()

	const afterTimeout = clearFocusedBackupHighlight(found.state)
	expect(afterTimeout.highlightedBackupId).toBeNull()
	expect(afterTimeout.handledBackupId).toBe('b2')

	const cleared = resolveFocusedBackup(afterTimeout, null, ['b1', 'b2'])
	expect(cleared.state).toEqual(initialFocusedBackupState)
})
