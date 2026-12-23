import type { Server } from '@amberite/contracts/core'
import type { Instance } from '@amberite/contracts/engine'
import * as Cause from 'effect/Cause'
import * as Option from 'effect/Option'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import { describe, expect, it } from 'vitest'

import { instanceList, serversOnCores } from './instanceList.ts'
import type { AccessibleShare } from './queries/sharing.ts'

const server = (serverId: string) => ({ serverId }) as Server
const share = (id: string) => ({ id }) as AccessibleShare
const instance = (id: string, shareId: string | null) =>
	({ id, sharedInstance: shareId === null ? null : { id: shareId } }) as Instance

describe('serversOnCores', () => {
	const cores = ['on', 'off', 'gone'].map((id) => ({ id, name: `Core ${id}` }))
	const lost = AsyncResult.failureWithPrevious(Cause.fail('offline'), {
		previous: Option.some(AsyncResult.success<ReadonlyArray<Server>, string>([server('b')])),
	})

	it('keeps the last seen servers of a Core that is off and drops a Core that left', () => {
		const servers = serversOnCores(
			cores,
			[
				{ args: { coreId: 'on' }, result: AsyncResult.success([server('a')]) },
				{ args: { coreId: 'off' }, result: lost },
				{ args: { coreId: 'gone' }, result: AsyncResult.success([server('c')]) },
			],
			[
				{ args: { coreId: 'off' }, result: AsyncResult.success('offline') },
				{ args: { coreId: 'gone' }, result: AsyncResult.success('notOnAccount') },
			],
		)
		expect(servers.map((each) => [each.server.serverId, each.coreName, each.online])).toEqual([
			['a', 'Core on', true],
			['b', 'Core off', false],
		])
	})
})

describe('instanceList', () => {
	it('lists instances, servers, then only the shares no instance here follows', () => {
		const list = instanceList({
			local: [instance('mine', null), instance('joined', 'installed')],
			servers: [{ coreId: 'on', coreName: 'Core on', online: true, server: server('lobby') }],
			shares: [share('installed'), share('other')],
		})
		expect(list.map((each) => [each._tag, each.id])).toEqual([
			['Local', 'mine'],
			['Local', 'joined'],
			['Server', 'lobby'],
			['Share', 'other'],
		])
	})
})
