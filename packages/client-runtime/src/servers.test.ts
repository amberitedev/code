import type { Server } from '@amberite/contracts/core'
import { expect, it } from 'vitest'

import { withoutFailedLink } from './servers.ts'

const dismissed = 'The install was cancelled.'
const server = (error: string | null, version: bigint | null, needsSetup = false) =>
	({ needsSetup, linkedInstance: { state: 'failed', error, version } }) as unknown as Server

it('a server set up as something else does not follow the instance that never reached it', () => {
	expect(withoutFailedLink(server(dismissed, null)).linkedInstance).toBeNull()
})

it.each([
	['failed and can be retried', server('No internet.', null)],
	['was dismissed on a server with nothing installed', server(dismissed, null, true)],
	['was dismissed after an earlier one', server(dismissed, 2n)],
])('a server still follows its instance when its update %s', (_, followed) => {
	expect(withoutFailedLink(followed)).toBe(followed)
})
