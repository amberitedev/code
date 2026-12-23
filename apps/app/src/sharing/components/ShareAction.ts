import { Engine } from '@amberite/client-runtime/engine'
import { AccessibleShares, AccountShareStorage } from '@amberite/client-runtime/queries/sharing'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, UiSchema } from 'effect/ui'

/** A change to an instance's share from its Share tab. */
const ShareChange = Schema.TaggedUnion({
	/** Shares the instance first when it has no share yet. */
	Invite: { userIds: Schema.Array(Schema.String) },
	/** `othersPending` tells the backend friends invited but not joined still keep the share. */
	Remove: { userId: Schema.String, othersPending: Schema.Boolean },
	/** Shares the instance first when it has no share yet. */
	CreateLink: {},
	RevokeLink: { inviteId: Schema.String },
	/** Deletes the share for everyone; the instance keeps its files. */
	StopSharing: {},
	/** Leaves a share the instance is a member of; the instance keeps its files. */
	Leave: { sharedInstanceId: Schema.String },
})

const ShareActed = UiSchema.TaggedEnum({
	Acted: {},
	FailedAction: { reason: Schema.String },
})

/** Changes the instance's share as `change` says. The instance itself follows live. */
export class ShareAction extends Command.Service<ShareAction>()('sharing/ShareAction', {
	args: { instanceId: Schema.String, change: ShareChange },
	success: ShareActed,
	// Sharing, stopping and leaving change which shares the account can install and what it stores.
	invalidates: () => [AccessibleShares, AccountShareStorage],
}) {
	static readonly layer = this.toLayer(
		Effect.map(Engine, (engine) => ({ instanceId, change }) => {
			const run = ShareChange.match(change, {
				Invite: ({ userIds }) => engine.InviteSharedInstanceUsers({ instanceId, userIds }),
				Remove: ({ userId, othersPending }) =>
					engine.RemoveSharedInstanceUsers({
						instanceId,
						userIds: [userId],
						hasPendingRecipients: othersPending,
					}),
				CreateLink: () =>
					engine.CreateSharedInstanceInviteLink({
						instanceId,
						maxAgeSeconds: null,
						maxUses: null,
						replaceInviteId: null,
					}),
				RevokeLink: ({ inviteId }) => engine.RevokeSharedInstanceInvite({ instanceId, inviteId }),
				StopSharing: () => engine.UnpublishSharedInstance({ instanceId }),
				Leave: ({ sharedInstanceId }) =>
					Effect.andThen(
						engine.LeaveRemoteSharedInstance({ sharedInstanceId }),
						engine.UnlinkSharedInstance({ instanceId }),
					),
			})
			return run.pipe(
				Effect.catchTags({ RpcClientError: Effect.die }),
				Effect.match({
					onSuccess: () => ShareActed.Acted(),
					onFailure: (error) => ShareActed.FailedAction({ reason: error.message }),
				}),
			)
		}),
	)
}
