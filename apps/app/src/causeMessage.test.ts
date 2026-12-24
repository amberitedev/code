import { InstanceNotFound } from '@amberite/contracts/engine'
import * as Cause from 'effect/Cause'
import { expect, it } from 'vitest'

import { causeMessage } from './causeMessage.ts'
import { ActionFailed } from './playing/commands.ts'

it('names a failure or a defect by its message', () => {
	expect(causeMessage(Cause.fail(new InstanceNotFound({ instanceId: 'x' })))).toBe(
		'There is no instance x.',
	)
	expect(causeMessage(Cause.fail(new ActionFailed({ reason: 'Not shared yet.' })))).toBe(
		'Not shared yet.',
	)
	expect(causeMessage(Cause.die(new Error('disk gone')))).toBe('disk gone')
})
