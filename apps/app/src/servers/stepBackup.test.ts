import { Backend } from '@amberite/client-runtime/backend'
import { explaining } from '@amberite/client-runtime/calls'
import { Cores } from '@amberite/client-runtime/core'
import { expect, it } from '@effect/vitest'
import * as Context from 'effect/Context'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { HttpClientError } from 'effect/http'
import { RpcClientError } from 'effect/rpc'
import { Socket } from 'effect/socket'
import type { Command } from 'effect/ui'

import { type BackupStep, StepServerBackup } from './stepBackup.ts'

const noCore = new RpcClientError.RpcClientError({
	reason: new Socket.SocketOpenError({ kind: 'Unknown', cause: 'refused' }),
})
const noBackend = new RpcClientError.RpcClientError({
	reason: new HttpClientError.HttpClientErrorSchema({ kind: 'TransportError' }),
})

/** What `step` answers with both the Core and the backend off. */
const offline = (step: typeof BackupStep.Type) =>
	Effect.gen(function* () {
		const run = yield* StepServerBackup
		return yield* run({ coreId: 'core', serverId: 'survival', step })
	}).pipe(
		Effect.provide(
			StepServerBackup.layer.pipe(
				Layer.provide(
					Layer.mergeAll(
						Layer.succeed(
							Backend,
							explaining('backend', { ReachCore: () => Effect.fail(noBackend) } as never),
						),
						Layer.mock(Cores)({
							client: () =>
								Effect.succeed(
									explaining('core', {
										RetryBackup: () => Effect.fail(noCore),
										AckOperation: () => Effect.fail(noCore),
									} as never),
								),
						}),
					),
				),
			),
		),
		// The handler uses none of the services a running App adds.
		Effect.provideContext(Context.empty() as Context.Context<Command.FrameworkService>),
	)

it.effect('a retry says which could not be reached, the Core or the backend', () =>
	Effect.gen(function* () {
		expect(yield* offline({ _tag: 'Retry', backupId: 'b1' })).toEqual({
			_tag: 'Failed',
			message:
				"Can't reach your Core. Check that it is running and that you're online, then try again.",
		})
		// A restore asks the backend for a ticket first.
		expect(yield* offline({ _tag: 'RetryRestore', backupId: 'b1', operationId: 1 })).toEqual({
			_tag: 'Failed',
			message: 'Could not reach Amberite. Check your connection and try again.',
		})
	}),
)
