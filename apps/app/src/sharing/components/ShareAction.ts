import { Engine } from '@amberite/client-runtime/engine'
import { LinkedModpackTag } from '@amberite/client-runtime/queries/content/InstanceContent'
import { AccessibleShares, AccountShareStorage } from '@amberite/client-runtime/queries/sharing'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

import { shareFailed, ShareFailed } from '../share-errors.ts'

/** A change to an instance's share from its Share tab. */
const ShareChange = Schema.TaggedUnion({
	Invite: { userId: Schema.String },
	/** `othersPending` tells the backend friends invited but not joined still keep the share. */
	Remove: { userId: Schema.String, othersPending: Schema.Boolean },
	RevokeLink: { inviteId: Schema.String },
	/** Leaves a share the instance is a member of; the instance keeps its files. */
	Leave: { sharedInstanceId: Schema.String },
	/** Stops following a modpack from a file, which an instance cannot be shared with. */
	UnlinkModpack: {},
})

/** Changes the instance's share as `change` says. The instance itself follows live. */
export class ShareAction extends Command.Service<ShareAction>()('sharing/ShareAction', {
	args: { instanceId: Schema.String, change: ShareChange },
	error: ShareFailed,
	// Stopping and leaving change which shares the account can install and what it stores.
	invalidates: ({ change }) =>
		change._tag === 'UnlinkModpack' ? [LinkedModpackTag] : [AccessibleShares, AccountShareStorage],
}) {
	static readonly layer = this.toLayer(
		Effect.map(Engine, (engine) => ({ instanceId, change }) => {
			const run = ShareChange.match(change, {
				Invite: ({ userId }) => engine.InviteSharedInstanceUsers({ instanceId, userIds: [userId] }),
				Remove: ({ userId, othersPending }) =>
					engine.RemoveSharedInstanceUsers({
						instanceId,
						userIds: [userId],
						hasPendingRecipients: othersPending,
					}),
				RevokeLink: ({ inviteId }) => engine.RevokeSharedInstanceInvite({ instanceId, inviteId }),
				Leave: ({ sharedInstanceId }) =>
					Effect.andThen(
						engine.LeaveRemoteSharedInstance({ sharedInstanceId }),
						engine.UnlinkSharedInstance({ instanceId }),
					),
				UnlinkModpack: () => engine.UnlinkModpack({ instanceId }),
			})
			return run.pipe(
				Effect.catchTags({ RpcClientError: Effect.die }),
				Effect.mapError(shareFailed),
				Effect.asVoid,
			)
		}),
	)
}
