import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { ServerBusy } from '@amberite/contracts/core'
import { expect, it } from '@effect/vitest'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import type { Command } from 'effect/ui'

import { StepServerBackup } from './stepBackup.ts'

it.effect('a retry the Core refuses says why', () =>
	Effect.gen(function* () {
		const step = yield* StepServerBackup
		expect(
			yield* step({
				coreId: 'core',
				serverId: 'survival',
				step: { _tag: 'Retry', backupId: 'b1' },
			}),
		).toEqual({
			_tag: 'Failed',
			message: 'A backup is copying the server. Try again once it is done.',
		})
	}).pipe(
		Effect.provide(
			StepServerBackup.layer.pipe(
				Layer.provide(
					Layer.mergeAll(
						Layer.mock(Backend)({}),
						Layer.mock(Cores)({
							client: () =>
								Effect.succeed({
									RetryBackup: () =>
										Effect.fail(new ServerBusy({ serverId: 'survival', state: 'backingUp' })),
								} as never),
						}),
					),
				),
			),
		),
		// The handler uses none of the services a running App adds.
		Effect.provideContext(Context.empty() as Context.Context<Command.FrameworkService>),
	),
)
