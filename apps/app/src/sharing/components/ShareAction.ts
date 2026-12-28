import { Engine } from '@amberite/client-runtime/engine'
import { LinkedModpackTag } from '@amberite/client-runtime/queries/content/InstanceContent'
import { AccountShareStorage, ShareMembers } from '@amberite/client-runtime/queries/sharing'
import { SearchUser } from '@amberite/contracts/backend'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

import { shareFailed, ShareFailed } from '../share-errors.ts'

/** A change to an instance's share. */
const ShareChange = Schema.TaggedUnion({
	Invite: { user: SearchUser },
	/** `othersPending` tells the backend friends invited but not joined still keep the share. */
	Remove: { userId: Schema.String, othersPending: Schema.Boolean },
	RevokeLink: { inviteId: Schema.String },
	/** Deletes the share, which the instance's user owns. */
	Unpublish: {},
	/** Stops following a share the instance is a member of; the instance keeps its files. */
	Unlink: {},
	/** Stops following a modpack from a file, which an instance cannot be shared with. */
	UnlinkModpack: {},
})

/**
 * Changes the instance's share as `change` says. The instance itself follows live, and who the
 * share reaches shows right away.
 */
export class ShareAction extends Command.Service<ShareAction>()('sharing/ShareAction', {
	args: { instanceId: Schema.String, change: ShareChange },
	error: ShareFailed,
	// Stopping and unlinking change what the account stores.
	invalidates: ({ change }) =>
		change._tag === 'UnlinkModpack' ? [LinkedModpackTag] : [AccountShareStorage],
	optimistic: ({ instanceId, change }) => {
		if (change._tag === 'Invite') {
			const { user } = change
			return [
				ShareMembers.patch({ instanceId }, (members) =>
					members.some(({ id }) => id === user.id)
						? members
						: [
								...members,
								{ ...user, joinedAt: null, lastPlayed: null, method: 'direct' as const },
							],
				),
			]
		}
		return change._tag === 'Remove'
			? [
					ShareMembers.patch({ instanceId }, (members) =>
						members.filter(({ id }) => id !== change.userId),
					),
				]
			: []
	},
}) {
	static readonly layer = this.toLayer(
		Effect.map(Engine, (engine) => ({ instanceId, change }) => {
			const run = ShareChange.match(change, {
				Invite: ({ user }) => engine.InviteSharedInstanceUsers({ instanceId, userIds: [user.id] }),
				Remove: ({ userId, othersPending }) =>
					engine.RemoveSharedInstanceUsers({
						instanceId,
						userIds: [userId],
						hasPendingRecipients: othersPending,
					}),
				RevokeLink: ({ inviteId }) => engine.RevokeSharedInstanceInvite({ instanceId, inviteId }),
				Unpublish: () => engine.UnpublishSharedInstance({ instanceId }),
				Unlink: () => engine.UnlinkSharedInstance({ instanceId }),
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
