import { settings } from '@amberite/contracts/app'
import { Local } from '@amberite/client-runtime/local'
import { retryQuery } from '@amberite/client-runtime/wire'
import { ApiCallError } from '@amberite/shared/errors'
import { Effect, Schema } from 'effect'
import { Query } from 'effect/ui'

/** Why this computer cannot sandbox instances, or null when it can. */
export class SandboxUnavailableReason extends Query.Service<SandboxUnavailableReason>()(
	'sandbox/SandboxUnavailableReason',
	{
		success: Schema.NullOr(Schema.String),
		error: ApiCallError,
		staleTime: 'Infinity',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) => () => retryQuery()(local.call(settings.getSandboxUnavailableReason)),
		),
	)
}
