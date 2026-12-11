import { localSharing } from '@amberite/contracts/app'
import { sharing } from '@amberite/contracts/backend'
import { instanceSharing, type ModrinthUser } from '@amberite/contracts/engine'
import { Backend } from '@amberite/client-runtime/backend'
import type { ContractClient } from '@amberite/client-runtime/contract'
import { Local } from '@amberite/client-runtime/local'
import { ApiCallError } from '@amberite/shared/errors'
import MinecraftServerIcon from '@modrinth/assets/external/illustrations/minecraft_server_icon.png?url'
import { Effect, Option, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Query } from 'effect/ui'

import { instanceIconUrl } from '../../features/library/shared-instances/use-shared-instance-owners.ts'
import {
	getSharedInstanceUnavailableReason,
	isSharedInstancesApiError,
	type SharedInstanceUnavailableReason,
} from '../../helpers/install.ts'
import type { SharedInstanceAvailability } from '../../helpers/shared-instance-errors.ts'
import type { GameInstance } from '../../helpers/types.ts'

// The old `createSharedInstanceContext` was a composable with its own refs, queries and watchers.
// Here its state is `SharedInstanceState`, kept in the instance page's Model and changed by the
// functions below from the page's `update`; what it showed is `sharedInstanceView`; its fetches are
// the queries and Commands in this file.
//
// PORT: useSharedInstanceEvent (packages/ui) on `shared_instance_users` (a member: run
// `SharedInstanceUpdatePreview.invalidate` after `refreshedAvailability`) and on
// `shared_instance_versions` (unless `findRunningSharedInstancePublish`: invalidate the instance's
// update previews), once the friends socket's events are ported.
// The page reports what `reportedActionError` and `VerifySharedInstanceOwner` find with
// helpers/shared-instance-errors.ts `notifySharedInstanceAvailability`.

export type SharedInstanceManager = {
	readonly type: 'user' | 'server'
	readonly name: string
	readonly avatarUrl?: string
	readonly tintBy: string
}

const UnavailableReason = Schema.Literals([
	'deleted',
	'access_revoked',
	'quarantined',
]) satisfies Schema.Codec<SharedInstanceUnavailableReason>

const OwnerProblem = Schema.Literals(['missing', 'wrong_account'])

/** The sharing state the page keeps in its Model. */
export const SharedInstanceState = Schema.Struct({
	forcedUnavailableReason: Schema.NullOr(UnavailableReason),
	/** What the backend said about an instance this App shares: it is gone, or another account owns it. */
	ownerProblem: Schema.NullOr(OwnerProblem),
	/**
	 * The local record is detached as soon as the backend reports the instance gone, so the role it
	 * had is kept to tell an owner's "no longer shared" from a member's "deleted".
	 */
	lastRole: Schema.NullOr(Schema.Literals(['owner', 'member'])),
})
export type SharedInstanceState = typeof SharedInstanceState.Type

export const initialSharedInstanceState = (
	instance: GameInstance | undefined,
): SharedInstanceState => ({
	forcedUnavailableReason: null,
	ownerProblem: null,
	lastRole: instance?.shared_instance?.role ?? null,
})

/** Who is signed in, as the page reads `GetAuth`. `ready` is false while it loads. */
export interface SharedInstanceAuth {
	readonly ready: boolean
	readonly sessionToken: string | null
	readonly userId: string | null
}

/** Whether the instance is linked to another account than the one signed in. */
const linkedToOtherAccount = (instance: GameInstance | undefined, auth: SharedInstanceAuth) => {
	if (!auth.ready) return false
	const expected = instance?.shared_instance?.linked_user_id
	return !!expected && auth.userId !== expected
}

/** The user `useUserQuery` read for the manager: `GetCachedUser`'s args, or none. */
export const managerUserId = (instance: GameInstance | undefined, auth: SharedInstanceAuth) => {
	const attachment = instance?.shared_instance
	if (!attachment) return null
	if (attachment.role === 'owner') {
		return linkedToOtherAccount(instance, auth) ? (attachment.linked_user_id ?? null) : null
	}
	return attachment.manager_id ?? null
}

/** The args of `SharedInstanceEligibility`, or undefined while nobody is signed in. */
export const eligibilityArgs = (auth: SharedInstanceAuth) =>
	auth.sessionToken && auth.userId ? { userId: auth.userId } : undefined

/** Whether the signed-in account may use shared instances at all. Asked once per account. */
export class SharedInstanceEligibility extends Query.Service<SharedInstanceEligibility>()(
	'instances/SharedInstanceEligibility',
	{
		args: { userId: Schema.String },
		success: Schema.Boolean,
		error: ApiCallError,
		staleTime: 'Infinity',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Local, (local) => () => local.call(localSharing.canUseSharedInstances)),
	)
}

const wrongAccountOf = (
	state: SharedInstanceState,
	instance: GameInstance | undefined,
	auth: SharedInstanceAuth,
) =>
	state.ownerProblem !== 'missing' &&
	(linkedToOtherAccount(instance, auth) || state.ownerProblem === 'wrong_account')

/**
 * The args of `SharedInstanceUpdatePreview` while it may be asked: an installed shared instance,
 * not locked to another account, online and signed in. Its entry takes `dropPrevious: true`.
 */
export const updatePreviewArgs = (
	state: SharedInstanceState,
	instance: GameInstance | undefined,
	auth: SharedInstanceAuth,
	offline: boolean,
) =>
	instance?.id &&
	instance.install_stage === 'installed' &&
	instance.shared_instance &&
	!wrongAccountOf(state, instance, auth) &&
	!offline &&
	auth.ready &&
	auth.sessionToken &&
	auth.userId
		? { instanceId: instance.id, userId: auth.userId }
		: undefined

/** What every sharing surface of the page shows. */
export function sharedInstanceView<Preview>({
	state,
	instance,
	auth,
	managerUser,
	eligibility,
	updatePreview,
	fileUrl,
}: {
	readonly state: SharedInstanceState
	readonly instance: GameInstance | undefined
	readonly auth: SharedInstanceAuth
	/** `GetCachedUser` of `managerUserId`. */
	readonly managerUser: ModrinthUser | null | undefined
	readonly eligibility: AsyncResult.AsyncResult<boolean, unknown>
	readonly updatePreview: AsyncResult.AsyncResult<Preview | null, unknown>
	/** `Local.fileUrl`, for a server icon on this computer. */
	readonly fileUrl: (path: string) => string
}) {
	const attachment = instance?.shared_instance
	const wrongAccount = wrongAccountOf(state, instance, auth)
	const missing = state.ownerProblem === 'missing'
	const unavailableReason = state.forcedUnavailableReason
	const manager: SharedInstanceManager | null = !attachment
		? null
		: attachment.server_manager_name
			? {
					type: 'server',
					name: attachment.server_manager_name,
					avatarUrl:
						instanceIconUrl(attachment.server_manager_icon_url, fileUrl) ?? MinecraftServerIcon,
					tintBy: attachment.server_manager_name,
				}
			: managerUser
				? {
						type: 'user',
						name: managerUser.username,
						...(managerUser.avatar_url ? { avatarUrl: managerUser.avatar_url } : {}),
						tintBy: managerUser.id,
					}
				: null
	const availability: SharedInstanceAvailability | null = missing
		? 'missing'
		: wrongAccount
			? 'wrong_account'
			: unavailableReason
	return {
		actionsLocked: wrongAccount,
		shareActionsLocked: wrongAccount || unavailableReason !== null || missing,
		unavailableReason,
		missing,
		/** The single state every sharing surface shows. `unavailableReason` is its member-side part. */
		availability,
		unavailableManager: manager?.name ?? null,
		manager,
		updatePreview: unavailableReason ? null : Option.getOrNull(AsyncResult.value(updatePreview)),
		/** When the update preview last loaded, kept through a failed check after it. */
		lastUpdateCheckAt: AsyncResult.isSuccess(updatePreview)
			? updatePreview.timestamp
			: AsyncResult.isFailure(updatePreview)
				? Option.getOrUndefined(updatePreview.previousSuccess)?.timestamp
				: undefined,
		expectedUserId: attachment?.linked_user_id ?? null,
		wrongAccount,
		signedOut: !auth.sessionToken,
		currentUserCanUseSharedInstances:
			!auth.sessionToken || Option.getOrUndefined(AsyncResult.value(eligibility)) !== false,
	}
}

/** The state once a sharing action or check found the shared instance unavailable, or not. */
export const setUnavailable = (
	state: SharedInstanceState,
	reason: SharedInstanceUnavailableReason | null,
): SharedInstanceState => {
	// To its owner a shared instance that is gone is "no longer shared", with a way to share again.
	if (reason && reason !== 'quarantined' && state.lastRole === 'owner') {
		return { ...state, forcedUnavailableReason: null, ownerProblem: 'missing' }
	}
	return {
		...state,
		forcedUnavailableReason: reason,
		ownerProblem: reason ? state.ownerProblem : null,
	}
}

/** The state after the page's instance changed, as the old watch on its id and share did. */
export const changedInstance = (
	state: SharedInstanceState,
	previous: GameInstance | undefined,
	next: GameInstance | undefined,
): SharedInstanceState => {
	const reset: SharedInstanceState =
		next?.id !== previous?.id
			? { forcedUnavailableReason: null, ownerProblem: null, lastRole: null }
			: next?.shared_instance?.id && next.shared_instance.id !== previous?.shared_instance?.id
				? // Attached to a different shared instance, so whatever was wrong with the old one is over.
					{ ...state, ownerProblem: null }
				: state
	const unquarantined =
		previous?.quarantined && !next?.quarantined && reset.forcedUnavailableReason === 'quarantined'
			? { ...reset, forcedUnavailableReason: null }
			: reset
	return { ...unquarantined, lastRole: next?.shared_instance?.role ?? unquarantined.lastRole }
}

/** The state after another account signed in. */
export const changedUser = (state: SharedInstanceState): SharedInstanceState =>
	state.ownerProblem === 'wrong_account' ? { ...state, ownerProblem: null } : state

/**
 * The state after `SharedInstanceUpdatePreview` answered (the entry's `onChange`). `notify` is
 * whether the page shows the error: a first failure with nothing loaded, outside a launch's check
 * (`isCheckingPreview`).
 */
export const answeredUpdatePreview = (
	state: SharedInstanceState,
	result: AsyncResult.AsyncResult<unknown, unknown>,
	previous: AsyncResult.AsyncResult<unknown, unknown>,
	checkingPreview: boolean,
): { readonly state: SharedInstanceState; readonly notify: boolean } => {
	if (AsyncResult.isSuccess(result)) {
		return { state: { ...state, forcedUnavailableReason: null }, notify: false }
	}
	if (!AsyncResult.isFailure(result)) return { state, notify: false }
	const error = AsyncResult.error(result)
	const reason = getSharedInstanceUnavailableReason(Option.getOrUndefined(error))
	if (reason) return { state: setUnavailable(state, reason), notify: false }
	return {
		state,
		notify:
			!AsyncResult.isFailure(previous) &&
			Option.isNone(AsyncResult.value(result)) &&
			!checkingPreview,
	}
}

/** The state before a refresh of availability or of the update preview reads again. */
export const refreshedAvailability = (state: SharedInstanceState): SharedInstanceState => ({
	...state,
	forcedUnavailableReason: null,
})

const OwnerCheck = Schema.Literals(['ok', 'missing', 'wrong_account', 'unknown'])
type OwnerCheck = typeof OwnerCheck.Type

const VerifyOwnerArgs = Schema.Struct({
	sharedInstanceId: Schema.String,
	userId: Schema.String,
	otherAccount: Schema.Boolean,
})

/**
 * Asks the backend whether the shared instance this App owns still exists and belongs to this
 * account. `unknown` leaves the state as it was: a failed connection, or a link to another account
 * that still works.
 *
 * When the instance is linked to another account (`otherAccount`), only "gone" is taken from the
 * backend: that offers Stop sharing, so a record pointing at a deleted instance or account can be
 * detached without deleting the instance, while a working link stays locked to its account.
 */
export const verifyOwner = (
	backend: ContractClient,
	{ sharedInstanceId, userId, otherAccount }: typeof VerifyOwnerArgs.Type,
) =>
	backend.call(sharing.ListInstanceUsers, { params: { id: sharedInstanceId } }).pipe(
		Effect.map(({ users }): OwnerCheck => {
			const owner = users.find((user) => user.join_type === 'owner')
			return owner && owner.id !== userId ? 'wrong_account' : 'ok'
		}),
		Effect.catch((error) =>
			Effect.succeed<OwnerCheck>(
				error.status === 404
					? 'missing'
					: otherAccount
						? 'unknown'
						: // A session the backend no longer accepts is a sign-in problem, not the wrong account.
							error.status === 401 && error.code !== 'invalid_credentials'
							? 'wrong_account'
							: 'unknown',
			),
		),
	)

/**
 * `verifyOwner` as a Command. Run it when a sharing surface opens, for an owner, online and signed
 * in. The page applies the answer with `verifiedOwner` unless the instance or account changed since.
 */
export class VerifySharedInstanceOwner extends Command.Service<VerifySharedInstanceOwner>()(
	'instances/VerifySharedInstanceOwner',
	{ args: VerifyOwnerArgs, success: OwnerCheck },
) {
	static readonly layer = this.toLayer(
		Effect.map(Backend, (backend) => (args) => verifyOwner(backend, args)),
	)
}

/** The state after `VerifySharedInstanceOwner` answered. */
export const verifiedOwner = (
	state: SharedInstanceState,
	answer: OwnerCheck,
): SharedInstanceState =>
	answer === 'unknown' ? state : { ...state, ownerProblem: answer === 'ok' ? null : answer }

/**
 * Where the error of a failed sharing action goes. A shared instance that is gone or belongs to
 * another account becomes the availability state (`unavailable`) and gets its own message;
 * the App's sharing commands report a refused request as plain text, so `verify` says to run
 * `VerifySharedInstanceOwner` and notify what it finds; anything else is `other`.
 */
export const reportedActionError = (error: unknown) => {
	const reason = getSharedInstanceUnavailableReason(error)
	if (reason) return { _tag: 'Unavailable', reason } as const
	return isSharedInstancesApiError(error)
		? ({ _tag: 'Other' } as const)
		: ({ _tag: 'Verify' } as const)
}

/**
 * Ends sharing for an instance this App owns. The backend's copy is deleted when it still has
 * one; when it has none, only the local record is detached. The page then clears `ownerProblem`.
 */
export class StopSharing extends Command.Service<StopSharing>()('instances/StopSharing', {
	args: { instanceId: Schema.String, owner: Schema.Boolean },
	error: ApiCallError,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Local,
			(local) =>
				({ instanceId, owner }) =>
					owner
						? local.call(instanceSharing.UnpublishSharedInstance, { params: { id: instanceId } })
						: Effect.void,
		),
	)
	// PORT: the old App also emptied the instance's shared members query (`instanceKeys.sharedMembers`),
	// once INST6 ports it: a `writes` of `[]` to that entry.
}
