import { AccountRpcs, CoreRpcs, DevRpcs, PublicRpcs } from '@amberite/contracts/schema/backend'
import { ApiFailure } from '@amberite/contracts/schema/protocol'
import { RpcMiddleware, type RpcGroup } from 'effect/rpc'

import { AccountAuth, CoreAuth, DevAuth } from './common/auth'

/** Answers a defect as `internal_error` and reports it, so no call fails any other way. */
export class Reported extends RpcMiddleware.Service<Reported>()('Reported', {
	error: ApiFailure,
}) {}

/** Every call the backend answers, each checked by the credential its group needs. */
export const Served = PublicRpcs.merge(
	AccountRpcs.middleware(AccountAuth),
	CoreRpcs.middleware(CoreAuth),
	DevRpcs.middleware(DevAuth),
	// Added last, so it wraps the credential checks too.
).middleware(Reported)

/** The handlers a domain answers: its share of {@link Served}, typed by each call. */
export type Handlers = Partial<RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof Served>>>
