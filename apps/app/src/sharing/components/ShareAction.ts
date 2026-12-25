import { Engine } from '@amberite/client-runtime/engine'
import { LinkedModpackTag } from '@amberite/client-runtime/queries/content/InstanceContent'
import { AccountShareStorage } from '@amberite/client-runtime/queries/sharing'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

import { shareFailed, ShareFailed } from '../share-errors.ts'

/** A change to an instance's share. */
const ShareChange = Schema.TaggedUnion({
	Invite: { userId: Schema.String },
	Remove: { userId: Schema.String },
	RevokeLink: { inviteId: Schema.String },
	/** Everyone loses access; the instance stays as it is. */
	StopSharing: {},
	/** Stops following a share the instance is a member of; the instance keeps its files. */
	Unlink: {},
	/** Stops following a modpack from a file, which an instance cannot be shared with. */
	UnlinkModpack: {},
})

/** Changes the instance's share as `change` says. The instance itself follows live. */
export class ShareAction extends Command.Service<ShareAction>()('sharing/ShareAction', {
	args: { instanceId: Schema.String, change: ShareChange },
	error: ShareFailed,
	// Stopping and unlinking change what the account stores.
	invalidates: ({ change }) =>
		change._tag === 'UnlinkModpack' ? [LinkedModpackTag] : [AccountShareStorage],
}) {
	static readonly layer = this.toLayer(
		Effect.map(Engine, (engine) => ({ instanceId, change }) => {
			const run = ShareChange.match(change, {
				Invite: ({ userId }) => engine.InviteSharedInstanceUsers({ instanceId, userIds: [userId] }),
				Remove: ({ userId }) =>
					engine.RemoveSharedInstanceUsers({
						instanceId,
						userIds: [userId],
					}),
				RevokeLink: ({ inviteId }) => engine.RevokeSharedInstanceInvite({ instanceId, inviteId }),
				StopSharing: () => engine.UnpublishSharedInstance({ instanceId }),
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
