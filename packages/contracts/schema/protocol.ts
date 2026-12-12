import { Schema } from 'effect'

export const PROTOCOL_VERSION = 2

/**
 * The most plain bytes one share version may hold. The App checks it before it uploads
 * anything; the backend enforces it. Placeholder, decide later.
 */
export const MAX_SHARE_BYTES = 1073741824

/**
 * What every account may keep on other people's Cores. The backend enforces it.
 * Placeholder, decide later.
 */
export const ALLOWANCE_BYTES = 3221225472

/** The most entries an archive a Core unpacks (a pack, a share, an upload) may have. */
export const MAX_ARCHIVE_ENTRIES = 200000

/**
 * The most an archive entry may grow when unpacked, as uncompressed bytes per compressed
 * byte. Past this it is a zip bomb.
 */
export const MAX_COMPRESSION_RATIO = 100

/**
 * The free disk space a Core keeps after anything it writes: what it writes must fit in the
 * free space less this.
 */
export const DISK_MARGIN_BYTES = 268435456

/** The most files one share version may hold. The backend enforces it. */
export const MAX_VERSION_FILES = 4096

/**
 * The most a version's object list in a store may weigh: [`MAX_VERSION_FILES`] objects take
 * well under a megabyte.
 */
export const MAX_VERSION_LIST_BYTES = 4194304

/**
 * The most files one request of a push carries: as many as the backend handles within a
 * Free-plan Worker's 10 ms of CPU, with room for a cold start. Measured by
 * `vp run backend:cpu`.
 */
export const PUSH_BATCH_FILES = 256

/** The folder a server's shared files live in. */
export const SERVER_SHARE_FOLDER = 'config'

/** Extensions of the config files a server's share may carry. */
export const SHAREABLE_CONFIG_EXTENSIONS: readonly string[] = [
	'json',
	'json5',
	'jsonc',
	'yml',
	'yaml',
	'css',
	'toml',
	'txt',
	'ini',
	'cfg',
	'conf',
	'properties',
	'xml',
	'nbt',
]

/** The folders a modpack file members do not get may be named in, by path. */
export const REMOVED_FILE_FOLDERS: readonly string[] = [
	'mods',
	'plugins',
	'datapacks',
	'shaderpacks',
	'resourcepacks',
]

/**
 * The endings of a modpack file members do not get, named by path: an addon archive, on or
 * turned off.
 */
export const REMOVED_FILE_SUFFIXES: readonly string[] = [
	'.jar',
	'.zip',
	'.jar.disabled',
	'.zip.disabled',
]

/** The `iss` of every ticket the backend signs. */
export const TICKET_ISSUER = 'amberite'

export const Method = Schema.Literals(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
export type Method = typeof Method.Type

export const Auth = Schema.Literals(['none', 'session', 'core_key', 'account', 'ticket', 'host'])
export type Auth = typeof Auth.Type

export const BodyKind = Schema.Literals(['json', 'empty', 'raw', 'stream', 'upgrade'])
export type BodyKind = typeof BodyKind.Type

export const ErrorCode = Schema.Literals([
	'invalid_input',
	'invalid_credentials',
	'unauthorized',
	'forbidden',
	'not_found',
	'method_not_allowed',
	'conflict',
	'rate_limited',
	'internal_error',
	'unsupported',
	'account_locked',
	'already_signed_in',
	'code_expired',
	'configuration_error',
	'core_removed',
	'core_offline',
	'duplicate_email',
	'invalid_address',
	'mail_error',
	'no_storage',
	'tickets_unavailable',
	'too_many_attempts',
	'username_taken',
	'weak_password',
	'wrong_code',
	'blacklisted',
	'core_not_found',
	'current_version',
	'icon_not_found',
	'instance_not_found',
	'invite_invalid',
	'invite_not_found',
	'members_only',
	'not_member',
	'not_moderator',
	'not_own_list',
	'not_owner',
	'push_in_flight',
	'quarantined',
	'share_too_large',
	'storage_quota',
	'too_many_files',
	'version_not_found',
	'already_friends',
	'cannot_friend_self',
	'own_friend_request',
	'ticket_required',
	'ticket_invalid',
	'ticket_wrong_core',
	'ticket_wrong_kind',
	'ticket_expired',
	'ticket_reused',
	'clock_wrong',
	'disk_full',
	'egress_spent',
	'eula_not_accepted',
	'not_managed',
	'already_running',
	'installing',
	'no_ports',
	'shared_instance_deleted',
	'shared_instance_access_revoked',
	'shared_instance_quarantined',
	'shared_instances_api_error',
	'shared_instance_file_not_allowed',
	'shared_instance_owner_behind',
	'shared_instance_limit_reached',
	'pool_no_storage',
	'pool_push_in_flight',
	'pool_too_large',
	'pool_disk_full',
	'pool_egress_spent',
	'pool_push_unconfirmed',
	'pool_files_broken',
	'pool_files_unavailable',
	'hash_error',
	'login_canceled',
	'not_logged_in',
	'no_loader_version',
	'launcher_error',
	'java_error',
	'metadata_error',
	'network_error',
	'archive_error',
	'path_error',
	'filesystem_error',
	'parse_error',
	'database_error',
	'directory_move_no_space',
	'directory_move_permission_denied',
	'directory_move_failed',
	'permission_denied',
	'api_error',
	'minecraft_auth_no_profile',
	'minecraft_auth_token_expired',
	'minecraft_auth_clock_out_of_sync',
	'minecraft_auth_rate_limited',
	'minecraft_auth_service_unavailable',
	'minecraft_auth_connection_refused',
	'minecraft_auth_network',
	'minecraft_auth_age_verification',
	'minecraft_auth_banned',
	'minecraft_auth_restricted',
	'minecraft_auth_no_xbox_profile',
	'minecraft_auth_terms_not_accepted',
	'minecraft_auth_region_unavailable',
	'minecraft_auth_adult_verification',
	'minecraft_auth_underage',
	'minecraft_auth_xsts_rejected',
	'minecraft_auth_error',
	'engine_unavailable',
	'external_save_failed',
	'cancelled',
	'unknown',
])
export type ErrorCode = typeof ErrorCode.Type

/** The HTTP status a REST answer with each code carries, as `ErrorCode::status()` gives it. */
export const ERROR_STATUS = {
	invalid_input: 400,
	invalid_address: 400,
	duplicate_email: 400,
	username_taken: 400,
	weak_password: 400,
	cannot_friend_self: 400,
	own_friend_request: 400,
	no_loader_version: 400,
	path_error: 400,
	parse_error: 400,
	invalid_credentials: 401,
	unauthorized: 401,
	ticket_required: 401,
	ticket_invalid: 401,
	ticket_wrong_core: 401,
	ticket_wrong_kind: 401,
	ticket_expired: 401,
	ticket_reused: 401,
	clock_wrong: 401,
	not_logged_in: 401,
	minecraft_auth_token_expired: 401,
	forbidden: 403,
	account_locked: 403,
	blacklisted: 403,
	members_only: 403,
	not_member: 403,
	not_moderator: 403,
	not_own_list: 403,
	not_owner: 403,
	quarantined: 403,
	eula_not_accepted: 403,
	shared_instance_access_revoked: 403,
	shared_instance_quarantined: 403,
	shared_instance_file_not_allowed: 403,
	permission_denied: 403,
	directory_move_permission_denied: 403,
	minecraft_auth_age_verification: 403,
	minecraft_auth_banned: 403,
	minecraft_auth_restricted: 403,
	minecraft_auth_no_xbox_profile: 403,
	minecraft_auth_no_profile: 403,
	minecraft_auth_terms_not_accepted: 403,
	minecraft_auth_region_unavailable: 403,
	minecraft_auth_adult_verification: 403,
	minecraft_auth_underage: 403,
	minecraft_auth_xsts_rejected: 403,
	not_found: 404,
	wrong_code: 404,
	core_not_found: 404,
	icon_not_found: 404,
	instance_not_found: 404,
	invite_invalid: 404,
	invite_not_found: 404,
	version_not_found: 404,
	method_not_allowed: 405,
	conflict: 409,
	already_signed_in: 409,
	current_version: 409,
	push_in_flight: 409,
	already_friends: 409,
	not_managed: 409,
	already_running: 409,
	installing: 409,
	pool_push_in_flight: 409,
	shared_instance_owner_behind: 409,
	login_canceled: 409,
	cancelled: 409,
	code_expired: 410,
	core_removed: 410,
	shared_instance_deleted: 410,
	share_too_large: 413,
	storage_quota: 413,
	too_many_files: 413,
	pool_too_large: 413,
	shared_instance_limit_reached: 413,
	rate_limited: 429,
	too_many_attempts: 429,
	egress_spent: 429,
	pool_egress_spent: 429,
	minecraft_auth_rate_limited: 429,
	unsupported: 501,
	network_error: 502,
	api_error: 502,
	shared_instances_api_error: 502,
	pool_files_unavailable: 502,
	pool_push_unconfirmed: 502,
	minecraft_auth_clock_out_of_sync: 502,
	minecraft_auth_connection_refused: 502,
	minecraft_auth_network: 502,
	minecraft_auth_error: 502,
	configuration_error: 503,
	core_offline: 503,
	mail_error: 503,
	no_storage: 503,
	tickets_unavailable: 503,
	no_ports: 503,
	pool_no_storage: 503,
	engine_unavailable: 503,
	minecraft_auth_service_unavailable: 503,
	disk_full: 507,
	pool_disk_full: 507,
	directory_move_no_space: 507,
	internal_error: 500,
	pool_files_broken: 500,
	hash_error: 500,
	launcher_error: 500,
	java_error: 500,
	metadata_error: 500,
	archive_error: 500,
	filesystem_error: 500,
	database_error: 500,
	directory_move_failed: 500,
	external_save_failed: 500,
	unknown: 500,
} as const satisfies Record<ErrorCode, number>

export const ApiError = Schema.Struct({
	error: ErrorCode,
	/** Ready to show. */
	description: Schema.String,
})
export type ApiError = typeof ApiError.Type

/** How a call fails: an {@link ApiError} as an Effect error. Yield one to fail a handler. */
export class ApiFailure extends Schema.TaggedError<ApiFailure>('amberite/ApiFailure')(
	'ApiFailure',
	{
		code: ErrorCode,
		/** Ready to show. */
		description: Schema.String,
	},
) {}

export const Hash = Schema.String
export type Hash = typeof Hash.Type

export const ModLoader = Schema.Literals([
	'vanilla',
	'forge',
	'fabric',
	'quilt',
	'neoforge',
	'paper',
])
export type ModLoader = typeof ModLoader.Type

export const ReleaseChannel = Schema.Literals(['release', 'beta', 'alpha'])
export type ReleaseChannel = typeof ReleaseChannel.Type

export const StoreUsage = Schema.Struct({
	/** What the store takes on disk, each file once, game files and Java included. */
	unique_bytes: Schema.Number,
	/** Files more than one instance links to. */
	shared_bytes: Schema.Number,
	/** Files no instance uses, which cleanup deletes. */
	unused_cache_bytes: Schema.Number,
	/** What linking saves over a copy in every instance. */
	estimated_saved_bytes: Schema.Number,
	/** Files copied into an instance because they could not be linked. */
	private_copy_bytes: Schema.Number,
	object_count: Schema.Number,
	damaged_objects: Schema.Number,
	/** How much unused files may take before cleanup deletes the oldest. */
	cache_limit_bytes: Schema.Number,
})
export type StoreUsage = typeof StoreUsage.Type

export const TicketKind = Schema.Literals(['session', 'store', 'fetch', 'pull'])
export type TicketKind = typeof TicketKind.Type

export const SessionTicket = Schema.Struct({
	iss: Schema.String,
	kind: TicketKind,
	/** The user id. */
	sub: Schema.String,
	name: Schema.String,
	avatar_url: Schema.NullOr(Schema.String),
	/** The Core it is for. */
	aud: Schema.String,
	/** Unix seconds. */
	iat: Schema.Number,
	/** Unix seconds. */
	exp: Schema.Number,
	/** Random one-time id. The Core records it in the same write that uses the ticket. */
	jti: Schema.String,
})
export type SessionTicket = typeof SessionTicket.Type

export const Audience = Schema.Union([Schema.String, Schema.Array(Schema.String)])
export type Audience = typeof Audience.Type

export const StoreTicket = Schema.Struct({
	iss: Schema.String,
	kind: TicketKind,
	aud: Audience,
	/** The version's hash. */
	root: Schema.String,
	bytes: Schema.Number,
	iat: Schema.Number,
	exp: Schema.Number,
	jti: Schema.String,
})
export type StoreTicket = typeof StoreTicket.Type

export const FetchTicket = Schema.Struct({
	iss: Schema.String,
	kind: TicketKind,
	aud: Audience,
	/** The version's hash. */
	root: Schema.String,
	iat: Schema.Number,
	exp: Schema.Number,
	jti: Schema.String,
})
export type FetchTicket = typeof FetchTicket.Type

export const StoreHost = Schema.Struct({
	id: Schema.String,
	/** `https://ip:port` on its own network. */
	address: Schema.String,
	/** `https://ip:port` from the internet, once known. */
	public_address: Schema.NullOr(Schema.String),
	/** SHA-256 of its certificate, lowercase hex. The only certificate a caller accepts there. */
	cert_fingerprint: Schema.String,
})
export type StoreHost = typeof StoreHost.Type

export const PullSource = Schema.Struct({
	core: StoreHost,
	ticket: Schema.String,
})
export type PullSource = typeof PullSource.Type

export const PullTicket = Schema.Struct({
	iss: Schema.String,
	kind: TicketKind,
	aud: Audience,
	/** The version's hash. */
	root: Schema.String,
	source: PullSource,
	iat: Schema.Number,
	exp: Schema.Number,
	jti: Schema.String,
})
export type PullTicket = typeof PullTicket.Type

export const PublicKey = Schema.Struct({
	/** Always `OKP`. */
	kty: Schema.String,
	/** Always `Ed25519`. */
	crv: Schema.String,
	/** The id a ticket names in its `kid` header. */
	kid: Schema.String,
	/** The key, base64url. */
	x: Schema.String,
})
export type PublicKey = typeof PublicKey.Type

export const PublicKeys = Schema.Struct({
	keys: Schema.Array(PublicKey),
})
export type PublicKeys = typeof PublicKeys.Type

// Shapes the App's, the engine's and the Core's REST still use from the backend's old wire. The
// backend's own contract is `src/backend.ts`.

const IconColor = Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/))

export const SharedIconBackground = Schema.Union([
	Schema.Struct({ type: Schema.Literal('color'), value: IconColor }),
	Schema.Struct({
		type: Schema.Literal('linear-top-down-gradient'),
		top_color: IconColor,
		bottom_color: IconColor,
	}),
])
export type SharedIconBackground = typeof SharedIconBackground.Type

export const SharedIconConfig = Schema.Struct({
	background: SharedIconBackground,
	symbol: Schema.String.check(Schema.isPattern(/^[a-z0-9_]{1,64}$/)),
})
export type SharedIconConfig = typeof SharedIconConfig.Type

export const UserStatus = Schema.Struct({
	user_id: Schema.String,
	profile_name: Schema.NullOr(Schema.String),
	last_update: Schema.String,
})
export type UserStatus = typeof UserStatus.Type

export const UserFriend = Schema.Struct({
	id: Schema.String,
	friend_id: Schema.String,
	accepted: Schema.Boolean,
	created: Schema.String,
})
export type UserFriend = typeof UserFriend.Type

export const Dialer = Schema.Struct({
	/** SHA-256 of the certificate it will show, lowercase hex. */
	id: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
	/** Where it might be reached, `ip:port` on UDP, best first. At most eight. */
	candidates: Schema.Array(Schema.String).check(Schema.isMaxLength(8)),
})
export type Dialer = typeof Dialer.Type

export const RemovedFile = Schema.Union([
	Schema.Struct({ type: Schema.Literal('version'), version_id: Schema.String }),
	Schema.Struct({ type: Schema.Literal('path'), parent: Schema.String, filename: Schema.String }),
])
export type RemovedFile = typeof RemovedFile.Type

export const UserIds = Schema.Struct({
	user_ids: Schema.Array(Schema.String).check(Schema.isMaxLength(100)),
})
export type UserIds = typeof UserIds.Type
