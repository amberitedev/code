import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { expect, it } from '@effect/vitest'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { RpcClientError } from 'effect/rpc'
import { Socket } from 'effect/socket'
import type { Command } from 'effect/ui'

import { StepServerBackup } from './stepBackup.ts'

it.effect('a retry while the Core is off says so', () =>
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
			message:
				"Can't reach your Core. Check that it is running and that you're online, then try again.",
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
										Effect.fail(
											new RpcClientError.RpcClientError({
												reason: new Socket.SocketOpenError({ kind: 'Unknown', cause: 'refused' }),
											}),
										),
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
