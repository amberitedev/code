import { Engine } from '@amberite/client-runtime/engine'
import { AccessibleShares, AccountShareStorage } from '@amberite/client-runtime/queries/sharing'
import { SharedInstanceInviteLink } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

import { shareFailed, ShareFailed } from './share-errors.ts'

/** How many people a share reaches besides its owner. */
export const SHARE_MEMBER_LIMIT = 50

/** How many people a new link lets in, while there is room for them. */
const NEW_LINK_USES = 10

/** The uses of a new link to a share that already reaches `members` people. */
export const newLinkUses = (members: number) =>
	Math.min(NEW_LINK_USES, SHARE_MEMBER_LIMIT - members)

/** Makes a link that joins the instance's share, sharing the instance first when it is not. */
export class CreateInviteLink extends Command.Service<CreateInviteLink>()(
	'sharing/CreateInviteLink',
	{
		args: {
			instanceId: Schema.String,
			/** Null is the longest a link can last. */
			maxAgeSeconds: Schema.NullOr(Schema.Number),
			maxUses: Schema.Number,
			/** The link this one takes the place of. */
			replaces: Schema.NullOr(Schema.String),
		},
		success: SharedInstanceInviteLink,
		error: ShareFailed,
		// The first link shares the instance.
		invalidates: () => [AccessibleShares, AccountShareStorage],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId, maxAgeSeconds, maxUses, replaces }) =>
					engine
						.CreateSharedInstanceInviteLink({
							instanceId,
							maxAgeSeconds,
							maxUses,
							replaceInviteId: replaces,
						})
						.pipe(Effect.catchTags({ RpcClientError: Effect.die }), Effect.mapError(shareFailed)),
		),
	)
}
