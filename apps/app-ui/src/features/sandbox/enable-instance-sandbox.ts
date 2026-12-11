import { type InstallJobSnapshot, instances } from '@amberite/contracts/engine'
import { Local } from '@amberite/client-runtime/local'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Command } from 'effect/ui'

import { installJobInstanceId } from '../../helpers/install.ts'

export type InstallSandboxChoice = { readonly sandbox: boolean }

/** Turns the sandbox on for an instance: its mode becomes `unrecognized`, keeping its other options. */
export class EnableInstanceSandbox extends Command.Service<EnableInstanceSandbox>()(
	'sandbox/EnableInstanceSandbox',
	{
		args: { instanceId: Schema.String },
		error: ApiCallError,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ instanceId }) =>
					Effect.gen(function* () {
						const instance = yield* local.call(instances.GetInstance, {
							params: { id: instanceId },
						})
						if (!instance) return
						yield* local.call(instances.EditInstance, {
							params: { id: instanceId },
							body: { sandbox: { ...instance.sandbox, mode: 'unrecognized' } },
						})
					}),
		),
	)
}

/** The old `enableInstallJobSandbox`: `EnableInstanceSandbox`'s args for a job's instance, if it has one. */
export const installJobSandboxArgs = (job: InstallJobSnapshot) => {
	const instanceId = installJobInstanceId(job)
	return instanceId ? { instanceId } : undefined
}
