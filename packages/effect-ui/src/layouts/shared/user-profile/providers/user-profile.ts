import { ApiCallError } from '@amberite/shared/errors'
import { Context, type Effect, Schema } from 'effect'
import { Command, Query } from 'effect/ui'

export interface UserProfilePatch {
	readonly badges?: number
	readonly bio?: string | null
	readonly role?: string
	readonly username?: string
}

export interface BlockedUserEntry {
	readonly user_id: string
}

/** Structural capability contract (`provideUserProfile` / `injectUserProfile`). */
export interface UserProfileContext<
	TUser = Record<string, unknown>,
	TProject = Record<string, unknown>,
	TOrganization = Record<string, unknown>,
	TCollection = Record<string, unknown>,
	TBlockedUser = BlockedUserEntry,
> {
	readonly getUser: (userId: string) => Effect.Effect<TUser, ApiCallError>
	readonly getProjects: (userId: string) => Effect.Effect<ReadonlyArray<TProject>, ApiCallError>
	readonly getOrganizations: (
		userId: string,
	) => Effect.Effect<ReadonlyArray<TOrganization>, ApiCallError>
	readonly getCollections: (
		userId: string,
	) => Effect.Effect<ReadonlyArray<TCollection>, ApiCallError>
	readonly patchUser: (userId: string, patch: UserProfilePatch) => Effect.Effect<void, ApiCallError>
	readonly changeAvatar: (
		userId: string,
		file: Blob,
		extension: string,
	) => Effect.Effect<void, ApiCallError>
	readonly deleteAvatar: (userId: string) => Effect.Effect<void, ApiCallError>
	readonly getBlockedUsers: Effect.Effect<ReadonlyArray<TBlockedUser>, ApiCallError>
	readonly blockUser: (userId: string) => Effect.Effect<void, ApiCallError>
	readonly unblockUser: (userId: string) => Effect.Effect<void, ApiCallError>
}

export class UserProfile extends Context.Service<UserProfile, UserProfileContext>()(
	'ui/UserProfile',
) {}

export const blockedUsersQueryKey = (userId?: string | null) =>
	['blocked-users', userId ?? null] as const

export const BlockedUsersTag = Query.Tag('blocked-users')

const unknownRecordSchema = Schema.declare(
	(input: unknown): input is Record<string, unknown> => typeof input === 'object' && input !== null,
)
const unknownListSchema = Schema.declare(
	(input: unknown): input is ReadonlyArray<Record<string, unknown>> => Array.isArray(input),
)
const blockedUsersSchema = Schema.declare(
	(input: unknown): input is ReadonlyArray<BlockedUserEntry> => Array.isArray(input),
)
const blobSchema = Schema.declare((input: unknown): input is Blob => input instanceof Blob)

export class GetUserProfile extends Query.Service<GetUserProfile>()('ui/user-profile/GetUser', {
	args: { userId: Schema.String },
	success: unknownRecordSchema,
	error: ApiCallError,
	staleTime: '30 seconds',
}) {}

export class GetUserProjects extends Query.Service<GetUserProjects>()(
	'ui/user-profile/GetProjects',
	{
		args: { userId: Schema.String },
		success: unknownListSchema,
		error: ApiCallError,
		staleTime: '30 seconds',
	},
) {}

export class GetUserOrganizations extends Query.Service<GetUserOrganizations>()(
	'ui/user-profile/GetOrganizations',
	{
		args: { userId: Schema.String },
		success: unknownListSchema,
		error: ApiCallError,
		staleTime: '30 seconds',
	},
) {}

export class GetUserCollections extends Query.Service<GetUserCollections>()(
	'ui/user-profile/GetCollections',
	{
		args: { userId: Schema.String },
		success: unknownListSchema,
		error: ApiCallError,
		staleTime: '30 seconds',
	},
) {}

export class GetBlockedUsers extends Query.Service<GetBlockedUsers>()(
	'ui/user-profile/GetBlockedUsers',
	{
		args: { userId: Schema.NullOr(Schema.String) },
		success: blockedUsersSchema,
		error: ApiCallError,
		staleTime: '30 seconds',
		tags: [BlockedUsersTag],
	},
) {}

export class PatchUserProfile extends Command.Service<PatchUserProfile>()(
	'ui/user-profile/PatchUser',
	{
		args: {
			userId: Schema.String,
			patch: Schema.Struct({
				badges: Schema.optional(Schema.Number),
				bio: Schema.optional(Schema.NullOr(Schema.String)),
				role: Schema.optional(Schema.String),
				username: Schema.optional(Schema.String),
			}),
		},
		error: ApiCallError,
	},
) {}

export class ChangeUserAvatar extends Command.Service<ChangeUserAvatar>()(
	'ui/user-profile/ChangeAvatar',
	{
		args: { userId: Schema.String, file: blobSchema, extension: Schema.String },
		error: ApiCallError,
	},
) {}

export class DeleteUserAvatar extends Command.Service<DeleteUserAvatar>()(
	'ui/user-profile/DeleteAvatar',
	{
		args: { userId: Schema.String },
		error: ApiCallError,
	},
) {}

export class BlockUser extends Command.Service<BlockUser>()('ui/user-profile/BlockUser', {
	args: { userId: Schema.String },
	error: ApiCallError,
	invalidates: () => [BlockedUsersTag],
}) {}

export class UnblockUser extends Command.Service<UnblockUser>()('ui/user-profile/UnblockUser', {
	args: { userId: Schema.String },
	error: ApiCallError,
	invalidates: () => [BlockedUsersTag],
}) {}
