import type { Server } from '@amberite/contracts/core'
import { expect, it } from 'vitest'

import { withoutFailedLink } from './servers.ts'

const server = (state: 'failed' | 'applying', version: bigint | null, needsSetup = false) =>
	({ needsSetup, linkedInstance: { state, version } }) as unknown as Server

it('a server set up as something else does not follow the instance that never reached it', () => {
	expect(withoutFailedLink(server('failed', null)).linkedInstance).toBeNull()
})

it.each([
	['can be retried on a server with nothing installed', server('failed', null, true)],
	['failed after an earlier one', server('failed', 2n)],
	['is being applied', server('applying', null)],
])('a server still follows its instance when its update %s', (_, followed) => {
	expect(withoutFailedLink(followed)).toBe(followed)
})
