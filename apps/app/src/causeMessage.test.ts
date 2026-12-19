import { InstanceNotFound } from '@amberite/contracts/engine'
import * as Cause from 'effect/Cause'
import { expect, it } from 'vitest'

import { causeMessage } from './causeMessage.ts'

it('names a failure or a defect by its message', () => {
	expect(causeMessage(Cause.fail(new InstanceNotFound({ instanceId: 'x' })))).toBe(
		'There is no instance x.',
	)
	expect(causeMessage(Cause.die(new Error('disk gone')))).toBe('disk gone')
})
