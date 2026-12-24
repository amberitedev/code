import { expect, it } from 'vitest'

import { nextBackupName } from './InlineBackup.ts'

it('numbers a copy after the last one', () => {
	const first = nextBackupName('Skyblock', [])
	const second = nextBackupName('Skyblock', ['Skyblock', first])
	expect(second).not.toBe(first)
	expect(nextBackupName('Skyblock', [second])).not.toBe(second)
})
