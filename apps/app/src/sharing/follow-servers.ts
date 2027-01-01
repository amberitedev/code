import { isCallFailed } from '@amberite/client-runtime/calls'
import { Cores } from '@amberite/client-runtime/core'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

const messages = defineMessages({
	coreOffline: {
		id: 'instance.linked-servers.push-failed.offline',
		defaultMessage: 'Check that your Core is running, then try again.',
	},
	backendUnreached: {
		id: 'instance.linked-servers.push-failed.backend-unreached',
		defaultMessage: 'Could not reach Amberite. Check your connection and try again.',
	},
	coreSignedOut: {
		id: 'instance.linked-servers.push-failed.signed-out',
		defaultMessage: 'Your Core is not signed in to this account. Add it again from Core settings.',
	},
	coreProblem: {
		id: 'instance.linked-servers.push-failed.problem',
		defaultMessage: 'Your Core ran into a problem. Try again in a moment.',
	},
})

/** Why a Core would not do what was asked. */
export const FollowProblem = Schema.Literals([
	'coreOffline',
	'backendUnreached',
	'coreSignedOut',
	'coreProblem',
])

export const followProblem = (error: { readonly _tag: string }): typeof FollowProblem.Type => {
	if (isCallFailed(error) && error.unreached)
		return error.callee === 'backend' ? 'backendUnreached' : 'coreOffline'
	return error._tag === 'SessionEnded' || error._tag === 'Forbidden'
		? 'coreSignedOut'
		: 'coreProblem'
}

/** Has each server apply the share's latest version. Answers the ones that would not. */
export class FollowServers extends Command.Service<FollowServers>()('sharing/FollowServers', {
	args: {
		servers: Schema.Array(
			Schema.Struct({ coreId: Schema.String, serverId: Schema.String, name: Schema.String }),
		),
		instanceId: Schema.String,
		instanceName: Schema.String,
		sharedInstanceId: Schema.String,
		restart: Schema.Boolean,
	},
	success: Schema.Struct({
		failed: Schema.Array(Schema.Struct({ name: Schema.String, problem: FollowProblem })),
	}),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ servers, ...push }) =>
					Effect.forEach(servers, ({ coreId, serverId, name }) =>
						Effect.scoped(
							Effect.flatMap(cores.client(coreId), (core) =>
								core.FollowInstance({ serverId, ...push }),
							),
						).pipe(
							Effect.as([]),
							Effect.catch((error) =>
								Effect.as(Effect.logWarning(`Could not push to server ${serverId}`, error), [
									{ name, problem: followProblem(error) },
								]),
							),
						),
					).pipe(Effect.map((failed) => ({ failed: failed.flat() }))),
		),
	)
}

/** What to do about a Core that would not do what was asked. */
export const followProblemText = (intl: VIntl, problem: typeof FollowProblem.Type) =>
	intl.formatMessage(messages[problem])
