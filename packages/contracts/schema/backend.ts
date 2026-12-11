import { Effect, Schema, SchemaIssue, Struct } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'

import { Raw, Socket, endpoint } from './endpoint'
import { ApiFailure, Hash, MAX_VERSION_FILES, PublicKeys, StoreHost } from './protocol'

/** A Rust `Option`: serde reads a key left out as null, so a caller may leave it out. */
const Nullable = <S extends Schema.Top>(schema: S) =>
	Schema.NullOr(schema).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null)))

export const NewSignInCode = Schema.Struct({
	core_id: Schema.String.check(Schema.isBetweenLength(1, 64)),
	/** The machine's name, shown to the owner before they approve. */
	name: Schema.String.check(Schema.isBetweenLength(1, 64)),
	/** Where the App reaches the Core, `https://ip:port`. */
	address: Schema.String.check(Schema.isBetweenLength(1, 512)),
	/** SHA-256 of the Core's certificate, lowercase hex. */
	cert_fingerprint: Nullable(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
})
export type NewSignInCode = typeof NewSignInCode.Type

export const SignInCode = Schema.Struct({
	code: Schema.String,
	key: Schema.String,
	/** Seconds. */
	expires_in: Schema.Number,
	/** Seconds. */
	poll_interval: Schema.Number,
})
export type SignInCode = typeof SignInCode.Type

export const CoreOwner = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
})
export type CoreOwner = typeof CoreOwner.Type

export const SignInStatus = Schema.Union([
	Schema.Struct({
		status: Schema.Literal('pending'),
	}),
	Schema.Struct({
		status: Schema.Literal('approved'),
		account: CoreOwner,
	}),
])
export type SignInStatus = typeof SignInStatus.Type

export const StateReport = Schema.Struct({
	version: Schema.String.check(Schema.isBetweenLength(1, 32)),
	/**
	 * Where this Core is on its own network, `https://ip:port`. The App connects there when it
	 * is on that network, and the store answers there.
	 */
	address: Schema.String.check(Schema.isBetweenLength(1, 512)),
	/** Where its store is reached from outside, once known. */
	public_address: Nullable(Schema.String.check(Schema.isBetweenLength(1, 512))),
	/** SHA-256 of the Core's certificate, lowercase hex: the only program the App connects to. */
	cert_fingerprint: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
})
export type StateReport = typeof StateReport.Type

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown, pattern: RegExp): value is string =>
	typeof value === 'string' && pattern.test(value)
const isCount = (value: unknown): value is number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const SHA1 = /^[0-9a-f]{40}$/
const SHA256 = /^[0-9a-f]{64}$/

/**
 * A list of up to `max` items, each read in one plain loop by `read`, which gives undefined for a
 * wrong one. Decoding thousands of items as structs costs a Worker more CPU than a request may
 * spend, so a list that long is checked this way.
 */
const CheckedList = <T, E = T>(
	read: (value: unknown) => T | undefined,
	expected: string,
	max = Infinity,
) =>
	Schema.declareConstructor<ReadonlyArray<T>, ReadonlyArray<E>>()(
		[],
		() => (input, ast, options) => {
			const wrong = () => Effect.fail(new SchemaIssue.InvalidType(ast, input, options))
			if (!Array.isArray(input) || input.length > max) return wrong()
			const items: T[] = []
			for (const value of input) {
				const item = read(value)
				if (item === undefined) return wrong()
				items.push(item)
			}
			return Effect.succeed(items)
		},
		{ expected },
	)

export const HeldVersion = Schema.Struct({
	/** The version's hash. */
	root: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
	/** The bytes of its objects. */
	bytes: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
})
export type HeldVersion = typeof HeldVersion.Type

export const StorageReport = Schema.Struct({
	/** This Core offers storage to other people's shares. Off, it holds only its owner's. */
	enabled: Schema.Boolean,
	/** The Core is installed as a service. */
	service: Schema.Boolean,
	cap: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
	used: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
	/** Free on the store's disk. */
	free: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
	/** What it may serve a day, and has served today (UTC). */
	egress_cap: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
	egress_today: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
	/** Every version the store holds whole. */
	versions: CheckedList(
		(value): HeldVersion | undefined => {
			if (!isRecord(value)) return
			const { root, bytes } = value
			if (isText(root, SHA256) && isCount(bytes)) return { root, bytes }
		},
		'versions with a hash and a size',
		10_000,
	),
})
export type StorageReport = typeof StorageReport.Type

export const PullOrder = Schema.Struct({
	root: Schema.String,
	/** A pull ticket naming the source Core. */
	ticket: Schema.String,
})
export type PullOrder = typeof PullOrder.Type

export const StorageAnswer = Schema.Struct({
	/** Versions to stop holding. */
	drop: Schema.Array(Schema.String),
	/** Versions to copy from another Core. */
	pull: Schema.Array(PullOrder),
})
export type StorageAnswer = typeof StorageAnswer.Type

export const ForgottenServer = Schema.Struct({
	server_id: Schema.String.check(Schema.isBetweenLength(1, 64)),
	share_id: Nullable(Schema.String.check(Schema.isBetweenLength(1, 64))),
})
export type ForgottenServer = typeof ForgottenServer.Type

export const EnteredCode = Schema.Struct({
	code: Schema.String.check(Schema.isBetweenLength(1, 32)),
})
export type EnteredCode = typeof EnteredCode.Type

export const PendingCore = Schema.Struct({
	/** The machine's name, shown so the user can tell it is their Core. */
	name: Schema.String,
})
export type PendingCore = typeof PendingCore.Type

export const ApprovedCore = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
})
export type ApprovedCore = typeof ApprovedCore.Type

export const ListedCore = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	/** The Core's own version. Null until it has started once since it learned to report it. */
	version: Nullable(Schema.String),
	/** Where this Core is on its own network, reported by the Core itself. */
	address: Schema.String,
	/** Where this Core is on the internet, once it has proven it can be reached there. */
	public_address: Nullable(Schema.String),
	/**
	 * SHA-256 of this Core's certificate. The App connects only to the program that holds it.
	 * Null for a Core that has not reported one yet.
	 */
	cert_fingerprint: Nullable(Schema.String),
	created: Schema.String,
	last_seen: Schema.String,
})
export type ListedCore = typeof ListedCore.Type

export const CoreTicket = Schema.Struct({
	ticket: Schema.String,
})
export type CoreTicket = typeof CoreTicket.Type

export const CoreId = Schema.Struct({
	id: Schema.String,
})
export type CoreId = typeof CoreId.Type

/** `ip:port`, an IPv6 address in brackets, as many as `connect::MAX_CANDIDATES`. */
const Candidates = Schema.Array(
	Schema.String.check(Schema.isPattern(/^(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\]):\d{1,5}$/i)),
).check(Schema.isMaxLength(8))

export const Dialer = Schema.Struct({
	/** SHA-256 of the certificate it will show, lowercase hex. */
	id: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
	/** Where it might be reached, `ip:port` on UDP, best first. At most eight. */
	candidates: Candidates,
})
export type Dialer = typeof Dialer.Type

export const Listener = Schema.Struct({
	candidates: Candidates,
})
export type Listener = typeof Listener.Type

export const Introduction = Schema.Struct({
	/** Names the answer. */
	request: Schema.String,
	dialer: Dialer,
})
export type Introduction = typeof Introduction.Type

export const Introduced = Schema.Struct({
	request: Schema.String.check(Schema.isBetweenLength(1, 64)),
	candidates: Candidates,
})
export type Introduced = typeof Introduced.Type

/** Text a person typed or a name: not blank, at most `max` characters. */
const Text = (max = 256) => Schema.String.check(Schema.isMaxLength(max), Schema.isPattern(/\S/))
const Count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))
const GamePort = Schema.Number.check(
	Schema.isInt(),
	Schema.isBetween({ minimum: 1, maximum: 65535 }),
)
const IconColor = Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/))
const IconImage = Schema.Uint8Array.check(Schema.isMaxLength(256 * 1024))
const UserIdList = Schema.Array(Text()).check(Schema.isMaxLength(100))
const LinkAge = Count.check(Schema.isLessThanOrEqualTo(31536000))
const LinkUses = Count.check(Schema.isLessThanOrEqualTo(10000))

export const NewServerShare = Schema.Struct({
	name: Text(),
	/** The server whose share this is. */
	server_id: Text(64),
})
export type NewServerShare = typeof NewServerShare.Type

export const SharedIconBackground = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('color'),
		value: IconColor,
	}),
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

export const SharedInstanceId = Schema.Struct({
	id: Schema.String,
})
export type SharedInstanceId = typeof SharedInstanceId.Type

export const InstanceInviteId = Schema.Struct({
	id: Schema.String,
	invite_id: Schema.String,
})
export type InstanceInviteId = typeof InstanceInviteId.Type

export const InstanceVersionId = Schema.Struct({
	id: Schema.String,
	version: Count,
})
export type InstanceVersionId = typeof InstanceVersionId.Type

export const InviteId = Schema.Struct({
	id: Schema.String,
})
export type InviteId = typeof InviteId.Type

export const IconUpload = Schema.Struct({
	id: Schema.String,
	upload: Schema.String,
})
export type IconUpload = typeof IconUpload.Type

export const BlacklistedUser = Schema.Struct({
	user_id: Schema.String,
})
export type BlacklistedUser = typeof BlacklistedUser.Type

export const ModeratedFile = Schema.Struct({
	id: Schema.String,
	version: Schema.Number,
	file: Schema.String,
})
export type ModeratedFile = typeof ModeratedFile.Type

export const CoreServerId = Schema.Struct({
	core_id: Schema.String,
	server_id: Schema.String,
})
export type CoreServerId = typeof CoreServerId.Type

export const ServerInviteId = Schema.Struct({
	core_id: Schema.String,
	server_id: Schema.String,
	invite_id: Schema.String,
})
export type ServerInviteId = typeof ServerInviteId.Type

export const SharedInstanceFilter = Schema.Struct({
	/** Only the caller's own id is allowed. */
	user: Schema.optionalKey(Schema.String),
	/** Also the shares the caller joined or plays through a server. */
	include_joined: Schema.optionalKey(Schema.Boolean),
})
export type SharedInstanceFilter = typeof SharedInstanceFilter.Type

export const NewSharedInstance = Schema.Struct({
	name: Text(),
})
export type NewSharedInstance = typeof NewSharedInstance.Type

export const CreatedId = Schema.Struct({
	id: Schema.String,
})
export type CreatedId = typeof CreatedId.Type

export const SharedInstanceUpdate = Schema.Struct({
	name: Text(),
})
export type SharedInstanceUpdate = typeof SharedInstanceUpdate.Type

export const OnlineStatus = Schema.Literals(['unknown', 'running', 'stopped'])
export type OnlineStatus = typeof OnlineStatus.Type

export const LinkedServer = Schema.Struct({
	/** The Minecraft address, `host:port`. */
	domain: Schema.String,
	region: Schema.String,
	online_status: Nullable(OnlineStatus),
})
export type LinkedServer = typeof LinkedServer.Type

export const SharedInstance = Schema.Struct({
	name: Schema.String,
	/** The URL of an uploaded image. Null for an icon editor icon, which `icon_config` holds. */
	icon: Nullable(Schema.String),
	icon_config: Nullable(SharedIconConfig),
	quarantine: Schema.Boolean,
	/** Someone other than the owner joined it once. */
	installed_once: Schema.Boolean,
	/** For a player, the server they came through, which the App adds to the instance's list. */
	linked_server: Nullable(LinkedServer),
})
export type SharedInstance = typeof SharedInstance.Type

export const JoinType = Schema.Literals(['owner', 'invite', 'link'])
export type JoinType = typeof JoinType.Type

export const InstanceUser = Schema.Struct({
	id: Schema.String,
	/** Null while the invite is pending. */
	joined_at: Nullable(Schema.String),
	join_type: JoinType,
	last_played: Nullable(Schema.String),
})
export type InstanceUser = typeof InstanceUser.Type

export const InstanceUsers = Schema.Struct({
	users: Schema.Array(InstanceUser),
	/** Invite links that still work. */
	tokens: Schema.Number,
})
export type InstanceUsers = typeof InstanceUsers.Type

export const UserIds = Schema.Struct({
	user_ids: UserIdList,
})
export type UserIds = typeof UserIds.Type

export const FailedInvites = Schema.Struct({
	failed: Schema.Array(Schema.String),
})
export type FailedInvites = typeof FailedInvites.Type

export const InviteLink = Schema.Struct({
	id: Schema.String,
	expiration: Schema.String,
	/** 0 for no limit. */
	max_uses: Schema.Number,
	uses: Schema.Number,
})
export type InviteLink = typeof InviteLink.Type

export const NewInviteLink = Schema.Struct({
	/** Seconds, a week when absent. 0 is a year. */
	max_age: Schema.optionalKey(LinkAge),
	/** 0, the default, for no limit. */
	max_uses: Schema.optionalKey(LinkUses),
})
export type NewInviteLink = typeof NewInviteLink.Type

export const Inviter = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	avatar: Nullable(Schema.String),
})
export type Inviter = typeof Inviter.Type

export const InviteManager = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('user'),
		id: Schema.String,
		name: Schema.String,
		avatar: Nullable(Schema.String),
	}),
	Schema.Struct({
		type: Schema.Literal('server'),
		name: Schema.String,
		icon: Nullable(Schema.String),
	}),
])
export type InviteManager = typeof InviteManager.Type

export const InviteUser = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	avatar: Nullable(Schema.String),
	joined_at: Nullable(Schema.String),
})
export type InviteUser = typeof InviteUser.Type

export const VersionDownload = Schema.Struct({
	holders: Schema.Array(StoreHost),
	ticket: Schema.String,
})
export type VersionDownload = typeof VersionDownload.Type

export const VersionUpload = Schema.Struct({
	core: StoreHost,
	ticket: Schema.String,
	expires: Schema.String,
})
export type VersionUpload = typeof VersionUpload.Type

export const VersionReports = Schema.Struct({
	/** Members whose files decrypted to the wrong bytes. */
	content: Schema.Number,
})
export type VersionReports = typeof VersionReports.Type

export const ExternalFile = Schema.Struct({
	file_name: Schema.String,
	file_type: Schema.String,
	/** Always null: the file is fetched from the stores by `object`. A push may leave it out. */
	url: Nullable(Schema.String),
	file_size: Schema.Number,
	/** What a member's install compares to skip a file it already has. */
	sha1: Schema.String,
	/** The SHA-256 of the plain bytes. */
	sha256: Hash,
	/** The SHA-256 of the encrypted object, which names it on the stores. */
	object: Hash,
	object_size: Schema.Number,
	/**
	 * The file's own key. Absent for content files, whose key derives from `sha256`, and in an
	 * invite's preview, which carries no keys.
	 */
	key: Schema.optionalKey(Hash),
})
export type ExternalFile = typeof ExternalFile.Type

function fileOf(value: unknown): ExternalFile | undefined {
	if (!isRecord(value)) return
	const {
		file_name,
		file_type,
		url = null,
		file_size,
		sha1,
		sha256,
		object,
		object_size,
		key,
	} = value
	if (
		isText(file_name, /\S/) &&
		file_name.length <= 1024 &&
		isText(file_type, /^[a-z0-9_-]{1,64}$/) &&
		(url === null || typeof url === 'string') &&
		isCount(file_size) &&
		isText(sha1, SHA1) &&
		isText(sha256, SHA256) &&
		isText(object, SHA256) &&
		isCount(object_size) &&
		(key === undefined || isText(key, SHA256))
	)
		return {
			file_name,
			file_type,
			url,
			file_size,
			sha1,
			sha256,
			object,
			object_size,
			...(key === undefined ? {} : { key }),
		}
}

/** A pushed version's files. Past `MAX_VERSION_FILES`, the backend says how many it takes. */
const PushedFiles = CheckedList<ExternalFile, typeof ExternalFile.Encoded>(
	fileOf,
	'files with names, types, sizes and hashes',
)

/**
 * A list the backend checked when a version was pushed, answered without checking each item
 * again: encoding thousands as structs costs as much CPU as decoding them.
 */
const StoredList = <T>() =>
	Schema.declare((value: unknown): value is ReadonlyArray<T> => Array.isArray(value))

export const RemovedFile = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('version'),
		version_id: Text(),
	}),
	Schema.Struct({
		type: Schema.Literal('path'),
		parent: Schema.String,
		filename: Schema.String,
	}),
])
export type RemovedFile = typeof RemovedFile.Type

export const InstanceVersion = Schema.Struct({
	version: Schema.Number,
	/** Its files are on the stores, so members can install it. */
	ready: Schema.Boolean,
	/** For a member, once it is ready and has files. */
	download: Schema.optionalKey(VersionDownload),
	/** For its owner, while it is not ready. */
	upload: Schema.optionalKey(VersionUpload),
	/** For its owner. */
	reports: Schema.optionalKey(VersionReports),
	/** The hash of its sorted distinct object hashes, which names it on the stores. */
	version_hash: Hash,
	external_files: StoredList<ExternalFile>(),
	/** The Modrinth versions of its content. */
	modrinth_ids: Schema.Array(Schema.String),
	/** The Modrinth version of the modpack it is based on. */
	modpack_id: Nullable(Schema.String),
	/** Files of the modpack that members do not get. Only with a modpack. */
	removed_files: StoredList<RemovedFile>(),
	game_version: Schema.String,
	/** `vanilla`, `fabric`, `forge`, `quilt` or `neoforge`. */
	loader: Schema.String,
	/** Empty for vanilla. */
	loader_version: Schema.String,
})
export type InstanceVersion = typeof InstanceVersion.Type

export const Invite = Schema.Struct({
	instance_id: Schema.String,
	instance_name: Schema.String,
	instance_icon: Nullable(Schema.String),
	instance_icon_config: Nullable(SharedIconConfig),
	/** Empty while no version is ready. */
	game_version: Schema.String,
	loader_version: Schema.String,
	inviter: Nullable(Inviter),
	managers: Schema.Array(InviteManager),
	/** Empty for a server's link: players never see the share's members. */
	instance_users: Schema.Array(InviteUser),
	/** With `?version=true`: the latest ready version, without file keys or download. */
	version: Schema.optionalKey(InstanceVersion),
})
export type Invite = typeof Invite.Type

export const InvitePreviewQuery = Schema.Struct({
	/** Adds the latest ready version. */
	version: Schema.optionalKey(Schema.Boolean),
})
export type InvitePreviewQuery = typeof InvitePreviewQuery.Type

export const VersionContent = Schema.Struct({
	/** The Modrinth versions of its content. */
	modrinth_ids: Schema.Array(Schema.String),
	/** The Modrinth version of the modpack it is based on. */
	modpack_id: Nullable(Schema.String),
	/** Files of the modpack that members do not get. Only with a modpack. */
	removed_files: StoredList<RemovedFile>(),
	game_version: Schema.String,
	/** `vanilla`, `fabric`, `forge`, `quilt` or `neoforge`. */
	loader: Schema.String,
	/** Empty for vanilla. */
	loader_version: Schema.String,
})
export type VersionContent = typeof VersionContent.Type

export const VersionManifest = Schema.Struct({
	/** The hash of its sorted distinct object hashes, which names it on the stores. */
	version_hash: Hash,
	external_files: StoredList<ExternalFile>(),
	/** The Modrinth versions of its content. */
	modrinth_ids: Schema.Array(Schema.String),
	/** The Modrinth version of the modpack it is based on. */
	modpack_id: Nullable(Schema.String),
	/** Files of the modpack that members do not get. Only with a modpack. */
	removed_files: StoredList<RemovedFile>(),
	game_version: Schema.String,
	/** `vanilla`, `fabric`, `forge`, `quilt` or `neoforge`. */
	loader: Schema.String,
	/** Empty for vanilla. */
	loader_version: Schema.String,
})
export type VersionManifest = typeof VersionManifest.Type

export const NewInstanceVersion = Schema.Struct({
	/** The owner's Core that runs a server of this share, which then holds its files. */
	server_core: Schema.optionalKey(Text(64)),
	/** The hash of its sorted distinct object hashes, which names it on the stores. */
	version_hash: Hash,
	external_files: PushedFiles,
	/** The Modrinth versions of its content. */
	modrinth_ids: Schema.Array(Text()).check(Schema.isMaxLength(1000)),
	/** The Modrinth version of the modpack it is based on. */
	modpack_id: Nullable(Text()),
	/** Files of the modpack that members do not get. Only with a modpack. */
	removed_files: CheckedList(
		(value): RemovedFile | undefined => {
			if (!isRecord(value)) return
			const { type, version_id, parent, filename } = value
			if (type === 'version' && isText(version_id, /\S/) && version_id.length <= 256)
				return { type, version_id }
			if (type === 'path' && typeof parent === 'string' && typeof filename === 'string')
				return { type, parent, filename }
		},
		'removed versions and paths',
		MAX_VERSION_FILES,
	),
	game_version: Text(),
	/** `vanilla`, `fabric`, `forge`, `quilt` or `neoforge`. */
	loader: Schema.String.check(Schema.isPattern(/^(vanilla|fabric|forge|quilt|neoforge)$/)),
	/** Empty for vanilla. */
	loader_version: Schema.String,
})
export type NewInstanceVersion = typeof NewInstanceVersion.Type

export const FaultKind = Schema.Literals(['object', 'content'])
export type FaultKind = typeof FaultKind.Type

export const VersionFault = Schema.Struct({
	core_id: Text(64),
	kind: FaultKind,
})
export type VersionFault = typeof VersionFault.Type

export const StoredVersion = Schema.Struct({
	version: Schema.Number,
	created: Schema.String,
	bytes: Schema.Number,
	ready: Schema.Boolean,
	/** The latest ready version, which members install. It cannot be deleted. */
	current: Schema.Boolean,
})
export type StoredVersion = typeof StoredVersion.Type

export const StoredShare = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	/** It is on someone else's Core, so it counts against the allowance. */
	counted: Schema.Boolean,
	/** What it counts against the allowance, 0 when not counted. */
	used: Schema.Number,
	/** What its kept versions take, counted or not. */
	size: Schema.Number,
	/** The account's own Cores holding it. */
	cores: Schema.Array(Schema.String),
	/** Newest first. */
	versions: Schema.Array(StoredVersion),
})
export type StoredShare = typeof StoredShare.Type

export const ShareStorage = Schema.Struct({
	used: Schema.Number,
	allowance: Schema.Number,
	/** Only the shares the account owns. */
	shares: Schema.Array(StoredShare),
})
export type ShareStorage = typeof ShareStorage.Type

export const BlacklistStatus = Schema.Struct({
	blacklisted: Schema.Boolean,
})
export type BlacklistStatus = typeof BlacklistStatus.Type

export const OutsideAddress = Schema.Struct({
	ip: Schema.String.check(Schema.isMaxLength(45), Schema.isPattern(/^[\da-f.:]+$/i)),
	port: GamePort,
})
export type OutsideAddress = typeof OutsideAddress.Type

export const FollowedShare = Schema.Struct({
	instance_id: Text(64),
	name: Text(),
	/** The server's game port on its Core. */
	port: GamePort,
	/**
	 * Where the Core's router opened it on the internet. Null while it has not, which keeps the
	 * last one known.
	 */
	outside: Nullable(OutsideAddress),
})
export type FollowedShare = typeof FollowedShare.Type

export const NewPlayers = Schema.Struct({
	user_ids: UserIdList,
	instance_id: Text(64),
	name: Text(),
	/** The server's game port on its Core. */
	port: GamePort,
	/**
	 * Where the Core's router opened it on the internet. Null while it has not, which keeps the
	 * last one known.
	 */
	outside: Nullable(OutsideAddress),
})
export type NewPlayers = typeof NewPlayers.Type

export const NewPlayerLink = Schema.Struct({
	instance_id: Text(64),
	name: Text(),
	/** The server's game port on its Core. */
	port: GamePort,
	/**
	 * Where the Core's router opened it on the internet. Null while it has not, which keeps the
	 * last one known.
	 */
	outside: Nullable(OutsideAddress),
	/** Seconds, a week when absent. 0 is a year. */
	max_age: Schema.optionalKey(LinkAge),
	/** 0, the default, for no limit. */
	max_uses: Schema.optionalKey(LinkUses),
})
export type NewPlayerLink = typeof NewPlayerLink.Type

export const Never = Schema.Never
export type Never = typeof Never.Type

export const Role = Schema.Literals(['developer', 'moderator', 'admin'])
export type Role = typeof Role.Type

export const UserCampaigns = Schema.Struct({
	pride_26: Nullable(Never),
})
export type UserCampaigns = typeof UserCampaigns.Type

export const UserLock = Schema.Struct({
	locked_by: Schema.String,
	reason: Schema.String,
	created: Schema.String,
})
export type UserLock = typeof UserLock.Type

export const User = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
	avatar_url: Nullable(Schema.String),
	raw_avatar_url: Nullable(Schema.String),
	bio: Nullable(Schema.String),
	created: Schema.String,
	role: Role,
	badges: Schema.Number,
	campaigns: UserCampaigns,
	auth_providers: Nullable(Schema.Array(Never)),
	email: Nullable(Schema.String),
	email_verified: Nullable(Schema.Boolean),
	has_password: Nullable(Schema.Boolean),
	has_totp: Nullable(Schema.Boolean),
	payout_data: Nullable(Never),
	stripe_customer_id: Nullable(Never),
	github_id: Nullable(Never),
	allow_friend_requests: Nullable(Schema.Boolean),
	eligibility_verified_at: Nullable(Schema.String),
	lock: Schema.optionalKey(Schema.NullOr(UserLock)),
})
export type User = typeof User.Type

export const SearchUser = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
	avatar_url: Nullable(Schema.String),
})
export type SearchUser = typeof SearchUser.Type

export const UserFriend = Schema.Struct({
	id: Schema.String,
	friend_id: Schema.String,
	accepted: Schema.Boolean,
	created: Schema.String,
})
export type UserFriend = typeof UserFriend.Type

export const UserUpdate = Schema.Struct({
	username: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._-]{1,39}$/))),
	bio: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isMaxLength(160)))),
	allow_friend_requests: Schema.optionalKey(Schema.Boolean),
})
export type UserUpdate = typeof UserUpdate.Type

export const AllProjects = Schema.Struct({
	projects: Schema.Array(Never),
	organizations: Schema.Record(Schema.String, Schema.Never),
})
export type AllProjects = typeof AllProjects.Type

export const Theme = Schema.Literals(['light', 'dark', 'oled', 'cocoa', 'retro'])
export type Theme = typeof Theme.Type

export const LayoutOption = Schema.Literals(['grid', 'rows'])
export type LayoutOption = typeof LayoutOption.Type

export const FriendPrivacy = Schema.Literals(['none', 'mutual', 'everyone'])
export type FriendPrivacy = typeof FriendPrivacy.Type

export const InvitePrivacy = Schema.Literals(['none', 'friends', 'everyone'])
export type InvitePrivacy = typeof InvitePrivacy.Type

export const AppearancePreferences = Schema.Struct({
	auto: Schema.Boolean,
	theme: Theme,
})
export type AppearancePreferences = typeof AppearancePreferences.Type

export const BehaviorPreferences = Schema.Struct({
	minimize_app: Schema.Boolean,
	refocus_on_game_close: Schema.Boolean,
	hide_right_sidebar: Schema.Boolean,
	show_jump_in: Schema.Boolean,
	compact_instance_cards: Schema.Boolean,
	show_play_time: Schema.Boolean,
	hide_nametag: Schema.Boolean,
	show_all_screenshots: Schema.Boolean,
	show_files_tab_in_instances: Schema.Boolean,
	show_worlds_tab_in_instances: Schema.Boolean,
	show_screenshots_tab_in_instances: Schema.Boolean,
	show_skin_selector_in_sidebar: Schema.Boolean,
	quick_instance_count: Schema.Number.check(
		Schema.isInt(),
		Schema.isBetween({ minimum: 0, maximum: 255 }),
	),
	warn_on_unknown_modpacks: Schema.Boolean,
	skip_non_essential_warnings: Schema.Boolean,
})
export type BehaviorPreferences = typeof BehaviorPreferences.Type

export const LocalizationPreferences = Schema.Struct({
	locale: Schema.String.check(Schema.isMaxLength(35), Schema.isPattern(/^[a-zA-Z0-9-]+$/)),
})
export type LocalizationPreferences = typeof LocalizationPreferences.Type

export const LayoutPreferences = Schema.Struct({
	mods: LayoutOption,
	plugins: LayoutOption,
	datapacks: LayoutOption,
	shaders: LayoutOption,
	resourcepacks: LayoutOption,
	modpacks: LayoutOption,
	servers: LayoutOption,
	users: LayoutOption,
})
export type LayoutPreferences = typeof LayoutPreferences.Type

export const SidebarPreferences = Schema.Struct({
	right_aligned_search: Schema.Boolean,
	left_aligned_content: Schema.Boolean,
})
export type SidebarPreferences = typeof SidebarPreferences.Type

export const SocialPreferences = Schema.Struct({
	friend_privacy: FriendPrivacy,
	shared_instances_privacy: InvitePrivacy,
})
export type SocialPreferences = typeof SocialPreferences.Type

export const UserPreferences = Schema.Struct({
	appearance: AppearancePreferences,
	behavior: BehaviorPreferences,
	localization: LocalizationPreferences,
	layouts: LayoutPreferences,
	sidebars: SidebarPreferences,
	social: SocialPreferences,
})
export type UserPreferences = typeof UserPreferences.Type

/** Each preference group, with only the fields that change. */
export const PreferencesUpdate = Schema.Struct({
	appearance: Schema.optionalKey(AppearancePreferences.mapFields(Struct.map(Schema.optionalKey))),
	behavior: Schema.optionalKey(BehaviorPreferences.mapFields(Struct.map(Schema.optionalKey))),
	localization: Schema.optionalKey(
		LocalizationPreferences.mapFields(Struct.map(Schema.optionalKey)),
	),
	layouts: Schema.optionalKey(LayoutPreferences.mapFields(Struct.map(Schema.optionalKey))),
	sidebars: Schema.optionalKey(SidebarPreferences.mapFields(Struct.map(Schema.optionalKey))),
	social: Schema.optionalKey(SocialPreferences.mapFields(Struct.map(Schema.optionalKey))),
})
export type PreferencesUpdate = typeof PreferencesUpdate.Type

export const NotificationAction = Schema.Struct({
	name: Schema.String,
	/** The method and the route to call. */
	action_route: Schema.Tuple([Schema.String, Schema.String]),
})
export type NotificationAction = typeof NotificationAction.Type

export const Notification = Schema.Struct({
	id: Schema.String,
	user_id: Schema.String,
	read: Schema.Boolean,
	created: Schema.String,
	body: Schema.StructWithRest(
		Schema.Struct({
			type: Schema.String,
		}),
		[Schema.Record(Schema.String, Schema.Unknown)],
	),
	name: Schema.String,
	text: Schema.String,
	link: Schema.String,
	actions: Schema.Array(NotificationAction),
})
export type Notification = typeof Notification.Type

export const SharedInstanceList = Schema.Literals([
	'shared_instance_users',
	'shared_instance_versions',
])
export type SharedInstanceList = typeof SharedInstanceList.Type

export const SharedInstanceChangeBody = Schema.Struct({
	type: SharedInstanceList,
	shared_instance_id: Schema.String,
})
export type SharedInstanceChangeBody = typeof SharedInstanceChangeBody.Type

export const SharedInstanceChange = Schema.Struct({
	body: SharedInstanceChangeBody,
})
export type SharedInstanceChange = typeof SharedInstanceChange.Type

export const UserStatus = Schema.Struct({
	user_id: Schema.String,
	profile_name: Nullable(Schema.String),
	last_update: Schema.String,
})
export type UserStatus = typeof UserStatus.Type

export const ServerToClientMessage = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('status_update'),
		status: UserStatus,
	}),
	Schema.Struct({
		type: Schema.Literal('user_offline'),
		id: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('friend_statuses'),
		statuses: Schema.Array(UserStatus),
	}),
	Schema.Struct({
		type: Schema.Literal('friend_request'),
		from: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('friend_request_rejected'),
		from: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('friend_socket_listening'),
		user: Schema.String,
		socket: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('friend_socket_stopped_listening'),
		user: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('socket_connected'),
		to_socket: Schema.String,
		new_socket: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('socket_closed'),
		socket: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('socket_data'),
		socket: Schema.String,
		data: Schema.Array(Schema.Number),
	}),
])
export type ServerToClientMessage = typeof ServerToClientMessage.Type

export const ClientToServerMessage = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('status_update'),
		profile_name: Nullable(Schema.String),
	}),
	Schema.Struct({
		type: Schema.Literal('socket_listen'),
		socket: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('socket_close'),
		socket: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('socket_send'),
		socket: Schema.String,
		data: Schema.Array(Schema.Number),
	}),
])
export type ClientToServerMessage = typeof ClientToServerMessage.Type

export const FriendsSocketMessage = Schema.Union([
	ServerToClientMessage,
	Notification,
	SharedInstanceChange,
])
export type FriendsSocketMessage = typeof FriendsSocketMessage.Type

export const UserRef = Schema.Struct({
	id: Schema.String,
})
export type UserRef = typeof UserRef.Type

export const NotificationRef = Schema.Struct({
	id: Schema.String,
})
export type NotificationRef = typeof NotificationRef.Type

export const AvatarRevision = Schema.Struct({
	user_id: Schema.String,
	revision: Schema.String,
})
export type AvatarRevision = typeof AvatarRevision.Type

export const IdList = Schema.Struct({
	ids: Schema.String,
})
export type IdList = typeof IdList.Type

export const UserSearch = Schema.Struct({
	query: Schema.String,
})
export type UserSearch = typeof UserSearch.Type

export const IconFormat = Schema.Struct({
	/** `png`, `jpg`, `jpeg`, `gif` or `webp`. */
	ext: Schema.String,
})
export type IconFormat = typeof IconFormat.Type

export const SocketCode = Schema.Struct({
	code: Schema.String,
})
export type SocketCode = typeof SocketCode.Type

export const Globals = Schema.Struct({
	tax_compliance_thresholds: Schema.Record(Schema.String, Schema.Number),
	captcha_enabled: Schema.Boolean,
	max_user_icon_size: Schema.Number,
	max_project_icon_size: Schema.Number,
	max_organization_icon_size: Schema.Number,
	max_collection_icon_size: Schema.Number,
	max_oauth_client_icon_size: Schema.Number,
	max_gallery_image_size: Schema.Number,
})
export type Globals = typeof Globals.Type

export const NewAccount = Schema.Struct({
	username: Schema.String.check(Schema.isBetweenLength(1, 39)),
	/** Its length and strength are the backend's to check, which answers `weak_password`. */
	password: Schema.String,
	email: Schema.String.check(Schema.isBetweenLength(1, 254)),
	account_consent: Schema.optionalKey(Schema.Boolean),
	/** Also issue the App a session of its own. */
	app_session: Schema.optionalKey(Schema.Boolean),
})
export type NewAccount = typeof NewAccount.Type

export const LoginCredentials = Schema.Struct({
	/** The username or the email. */
	username: Schema.String.check(Schema.isBetweenLength(1, 254)),
	password: Schema.String.check(Schema.isBetweenLength(1, 256)),
	app_session: Schema.optionalKey(Schema.Boolean),
})
export type LoginCredentials = typeof LoginCredentials.Type

export const TwoFactorLogin = Schema.Struct({
	code: Schema.String.check(Schema.isBetweenLength(1, 1024)),
	flow: Schema.String.check(Schema.isBetweenLength(1, 1024)),
	app_session: Schema.optionalKey(Schema.Boolean),
})
export type TwoFactorLogin = typeof TwoFactorLogin.Type

export const TwoFactorRequired = Schema.Literal('2fa_required')
export type TwoFactorRequired = typeof TwoFactorRequired.Type

export const TwoFactorChallenge = Schema.Struct({
	error: TwoFactorRequired,
	description: Schema.String,
	flow: Schema.String,
})
export type TwoFactorChallenge = typeof TwoFactorChallenge.Type

export const AuthSession = Schema.Struct({
	session: Schema.String,
	app_session: Schema.optionalKey(Schema.String),
	id: Schema.String,
	user_id: Schema.String,
	created: Schema.String,
	last_login: Schema.String,
	expires: Schema.String,
	/** Until when [`RefreshSession`] can rotate it. */
	refresh_expires: Schema.String,
	user_agent: Schema.String,
	ip: Schema.String,
	os: Nullable(Never),
	platform: Nullable(Never),
	city: Nullable(Never),
	country: Nullable(Never),
	/** Whether it is the session making the request. */
	current: Schema.Boolean,
})
export type AuthSession = typeof AuthSession.Type

export const LoginAnswer = Schema.Union([TwoFactorChallenge, AuthSession])
export type LoginAnswer = typeof LoginAnswer.Type

export const UserSession = Schema.Struct({
	session: Nullable(Never),
	id: Schema.String,
	user_id: Schema.String,
	created: Schema.String,
	last_login: Schema.String,
	expires: Schema.String,
	/** Until when [`RefreshSession`] can rotate it. */
	refresh_expires: Schema.String,
	user_agent: Schema.String,
	ip: Schema.String,
	os: Nullable(Never),
	platform: Nullable(Never),
	city: Nullable(Never),
	country: Nullable(Never),
	/** Whether it is the session making the request. */
	current: Schema.Boolean,
})
export type UserSession = typeof UserSession.Type

export const SessionRef = Schema.Struct({
	id: Schema.String,
})
export type SessionRef = typeof SessionRef.Type

export const PasswordReset = Schema.Struct({
	/** The username or the email. */
	username: Schema.String.check(Schema.isBetweenLength(1, 254)),
})
export type PasswordReset = typeof PasswordReset.Type

export const PasswordUpdate = Schema.Struct({
	flow: Schema.optionalKey(Schema.String),
	old_password: Schema.optionalKey(Schema.String.check(Schema.isBetweenLength(1, 256))),
	new_password: Schema.optionalKey(Schema.String),
})
export type PasswordUpdate = typeof PasswordUpdate.Type

export const TwoFactorSecret = Schema.Struct({
	/** Base32, for the authenticator. */
	secret: Schema.String,
	flow: Schema.String,
})
export type TwoFactorSecret = typeof TwoFactorSecret.Type

export const TwoFactorSetup = Schema.Struct({
	code: Schema.String.check(Schema.isBetweenLength(1, 1024)),
	flow: Schema.String.check(Schema.isBetweenLength(1, 1024)),
})
export type TwoFactorSetup = typeof TwoFactorSetup.Type

export const BackupCodes = Schema.Struct({
	backup_codes: Schema.Array(Schema.String),
})
export type BackupCodes = typeof BackupCodes.Type

export const TwoFactorCode = Schema.Struct({
	code: Schema.String.check(Schema.isBetweenLength(1, 1024)),
})
export type TwoFactorCode = typeof TwoFactorCode.Type

export const EmailVerification = Schema.Struct({
	flow: Schema.String.check(Schema.isBetweenLength(1, 1024)),
})
export type EmailVerification = typeof EmailVerification.Type

export const EmailUpdate = Schema.Struct({
	email: Schema.String.check(Schema.isBetweenLength(1, 254)),
})
export type EmailUpdate = typeof EmailUpdate.Type

export const LockReason = Schema.Struct({
	reason: Schema.String.check(Schema.isBetweenLength(1, 65536)),
})
export type LockReason = typeof LockReason.Type

export const ForcedPasswordReset = Schema.Struct({
	email: Schema.optionalKey(Schema.String),
})
export type ForcedPasswordReset = typeof ForcedPasswordReset.Type

export const ScenarioLogin = Schema.Struct({
	username: Schema.String.check(Schema.isBetweenLength(1, 39)),
})
export type ScenarioLogin = typeof ScenarioLogin.Type

export const EmailKind = Schema.Literals(['verify_email', 'reset_password'])
export type EmailKind = typeof EmailKind.Type

export const OutboxEmail = Schema.Struct({
	id: Schema.String,
	recipient: Schema.String,
	kind: EmailKind,
	flow: Schema.String,
	created: Schema.String,
})
export type OutboxEmail = typeof OutboxEmail.Type

export const SqlStatement = Schema.Struct({
	sql: Schema.String.check(Schema.isBetweenLength(1, 100_000)),
	params: Schema.Array(Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))),
})
export type SqlStatement = typeof SqlStatement.Type

export const SqlAnswer = Schema.Struct({
	rows: Schema.Array(
		Schema.Record(Schema.String, Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))),
	),
	changes: Schema.Number,
})
export type SqlAnswer = typeof SqlAnswer.Type

/** Calls the App, a Core or the dev runner makes, by the credential they carry. */
export const PublicRpcs = RpcGroup.make(
	/** `POST /core/auth/poll` (cores) Sent with the Core's key before approval makes it a Core's key. */
	Rpc.make('PollSignIn', { success: SignInStatus, error: ApiFailure }),
	/** `POST /session/refresh` (accounts) Sent with a session past its expiry but not its refresh expiry. */
	Rpc.make('RefreshSession', { success: AuthSession, error: ApiFailure }),
	/** `POST /core/auth/code` (cores) */
	Rpc.make('RequestSignInCode', { payload: NewSignInCode, success: SignInCode, error: ApiFailure }),
	/** `GET /v1/invites/{id}` (sharing) */
	Rpc.make('GetInvite', {
		payload: { ...InviteId.fields, ...InvitePreviewQuery.fields },
		success: Invite,
		error: ApiFailure,
	}),
	/** `GET /users/search` (social) */
	Rpc.make('SearchUsers', {
		payload: UserSearch,
		success: Schema.Array(SearchUser),
		error: ApiFailure,
	}),
	/** `GET /users` (social) Sent with a session or without: anyone may see a profile. */
	Rpc.make('GetUsers', { payload: IdList, success: Schema.Array(User), error: ApiFailure }),
	/** `GET /user/{id}` (social) Sent with a session or without. */
	Rpc.make('GetUser', { payload: UserRef, success: User, error: ApiFailure }),
	/** `POST /auth/create` (accounts) */
	Rpc.make('CreateAccount', { payload: NewAccount, success: AuthSession, error: ApiFailure }),
	/** `POST /auth/create/validate` (accounts) */
	Rpc.make('ValidateNewAccount', { payload: NewAccount, error: ApiFailure }),
	/** `POST /auth/login` (accounts) */
	Rpc.make('LogIn', { payload: LoginCredentials, success: LoginAnswer, error: ApiFailure }),
	/** `POST /auth/login/2fa` (accounts) */
	Rpc.make('LogInTwoFactor', { payload: TwoFactorLogin, success: AuthSession, error: ApiFailure }),
	/** `POST /auth/password/reset` (accounts) */
	Rpc.make('RequestPasswordReset', { payload: PasswordReset, error: ApiFailure }),
	/** `PATCH /auth/password` (accounts) Sent with a session, or signed out with a reset email's `flow`. */
	Rpc.make('ChangePassword', { payload: PasswordUpdate, error: ApiFailure }),
	/** `POST /auth/email/verify` (accounts) */
	Rpc.make('VerifyEmail', { payload: EmailVerification, error: ApiFailure }),
)

export const AccountRpcs = RpcGroup.make(
	/** `POST /cores/approve/lookup` (cores) */
	Rpc.make('LookUpSignInCode', { payload: EnteredCode, success: PendingCore, error: ApiFailure }),
	/** `POST /cores/approve` (cores) */
	Rpc.make('ApproveSignInCode', { payload: EnteredCode, success: ApprovedCore, error: ApiFailure }),
	/** `GET /cores` (cores) */
	Rpc.make('ListCores', { success: Schema.Array(ListedCore), error: ApiFailure }),
	/** `POST /cores/{id}/ticket` (cores) */
	Rpc.make('IssueTicket', { payload: CoreId, success: CoreTicket, error: ApiFailure }),
	/** `POST /cores/{id}/introduce` (cores) */
	Rpc.make('Introduce', {
		payload: { ...CoreId.fields, body: Dialer },
		success: Listener,
		error: ApiFailure,
	}),
	/** `DELETE /cores/{id}` (cores) */
	Rpc.make('RemoveCore', { payload: CoreId, error: ApiFailure }),
	/** `GET /v1/instances` (sharing) */
	Rpc.make('ListSharedInstances', {
		payload: SharedInstanceFilter,
		success: Schema.Array(Schema.String),
		error: ApiFailure,
	}),
	/** `POST /v1/instances` (sharing) */
	Rpc.make('CreateSharedInstance', {
		payload: NewSharedInstance,
		success: CreatedId,
		error: ApiFailure,
	}),
	/** `GET /v1/instances/{id}` (sharing) */
	Rpc.make('GetSharedInstance', {
		payload: SharedInstanceId,
		success: SharedInstance,
		error: ApiFailure,
	}),
	/** `PATCH /v1/instances/{id}` (sharing) */
	Rpc.make('UpdateSharedInstance', {
		payload: { ...SharedInstanceId.fields, ...SharedInstanceUpdate.fields },
		error: ApiFailure,
	}),
	/** `DELETE /v1/instances/{id}` (sharing) */
	Rpc.make('DeleteSharedInstance', { payload: SharedInstanceId, error: ApiFailure }),
	/** `GET /v1/instances/{id}/users` (sharing) */
	Rpc.make('ListInstanceUsers', {
		payload: SharedInstanceId,
		success: InstanceUsers,
		error: ApiFailure,
	}),
	/** `POST /v1/instances/{id}/users` (sharing) */
	Rpc.make('InviteInstanceUsers', {
		payload: { ...SharedInstanceId.fields, ...UserIds.fields },
		success: FailedInvites,
		error: ApiFailure,
	}),
	/** `DELETE /v1/instances/{id}/users` (sharing) */
	Rpc.make('RemoveInstanceUsers', {
		payload: { ...SharedInstanceId.fields, ...UserIds.fields },
		error: ApiFailure,
	}),
	/** `GET /v1/instances/{id}/invites` (sharing) */
	Rpc.make('ListInvites', {
		payload: SharedInstanceId,
		success: Schema.Array(InviteLink),
		error: ApiFailure,
	}),
	/** `POST /v1/instances/{id}/invites` (sharing) */
	Rpc.make('CreateInvite', {
		payload: { ...SharedInstanceId.fields, ...NewInviteLink.fields },
		success: CreatedId,
		error: ApiFailure,
	}),
	/** `POST /v1/instances/{id}/invites/pending` (sharing) */
	Rpc.make('AcceptPendingInvite', { payload: SharedInstanceId, error: ApiFailure }),
	/** `DELETE /v1/instances/{id}/invites/pending` (sharing) */
	Rpc.make('DeclinePendingInvite', { payload: SharedInstanceId, error: ApiFailure }),
	/** `POST /v1/instances/{id}/invites/{invite_id}` (sharing) */
	Rpc.make('AcceptInvite', { payload: InstanceInviteId, error: ApiFailure }),
	/** `DELETE /v1/instances/{id}/invites/{invite_id}` (sharing) */
	Rpc.make('DeleteInvite', { payload: InstanceInviteId, error: ApiFailure }),
	/** `GET /v1/instances/{id}/versions` (sharing) */
	Rpc.make('GetLatestVersion', {
		payload: SharedInstanceId,
		success: InstanceVersion,
		error: ApiFailure,
	}),
	/** `POST /v1/instances/{id}/versions` (sharing) */
	Rpc.make('CreateVersion', {
		payload: { ...SharedInstanceId.fields, ...NewInstanceVersion.fields },
		success: InstanceVersion,
		error: ApiFailure,
	}),
	/** `GET /v1/instances/{id}/versions/{version}` (sharing) */
	Rpc.make('GetVersion', {
		payload: InstanceVersionId,
		success: InstanceVersion,
		error: ApiFailure,
	}),
	/** `DELETE /v1/instances/{id}/versions/{version}` (sharing) */
	Rpc.make('DeleteVersion', { payload: InstanceVersionId, error: ApiFailure }),
	/** `POST /v1/instances/{id}/versions/{version}/reports` (sharing) */
	Rpc.make('ReportVersion', {
		payload: { ...InstanceVersionId.fields, ...VersionFault.fields },
		error: ApiFailure,
	}),
	/** `PUT /v1/instances/{id}/icon` (sharing) */
	Rpc.make('SetIcon', {
		payload: { ...SharedInstanceId.fields, image: IconImage },
		error: ApiFailure,
	}),
	/** `PUT /v1/instances/{id}/icon/generated` (sharing) */
	Rpc.make('SetGeneratedIcon', {
		payload: { ...SharedInstanceId.fields, ...SharedIconConfig.fields },
		error: ApiFailure,
	}),
	/** `DELETE /v1/instances/{id}/icon` (sharing) */
	Rpc.make('RemoveIcon', { payload: SharedInstanceId, error: ApiFailure }),
	/** `GET /v1/storage` (sharing) */
	Rpc.make('GetShareStorage', { success: ShareStorage, error: ApiFailure }),
	/** `GET /v1/blacklist/{user_id}` (sharing) */
	Rpc.make('GetBlacklistStatus', {
		payload: BlacklistedUser,
		success: BlacklistStatus,
		error: ApiFailure,
	}),
	/** `POST /v1/moderation/blacklist` (sharing) */
	Rpc.make('BlacklistUsers', { payload: UserIds, error: ApiFailure }),
	/** `DELETE /v1/moderation/blacklist` (sharing) */
	Rpc.make('UnblacklistUsers', { payload: UserIds, error: ApiFailure }),
	/** `DELETE /v1/moderation/instances/{id}/versions/{version}/files/{file}` (sharing) */
	Rpc.make('DeleteModeratedFile', { payload: ModeratedFile, error: ApiFailure }),
	/** `GET /v1/servers/{core_id}/{server_id}/players` (sharing) */
	Rpc.make('ListPlayers', { payload: CoreServerId, success: InstanceUsers, error: ApiFailure }),
	/** `POST /v1/servers/{core_id}/{server_id}/players` (sharing) */
	Rpc.make('InvitePlayers', {
		payload: { ...CoreServerId.fields, ...NewPlayers.fields },
		success: FailedInvites,
		error: ApiFailure,
	}),
	/** `DELETE /v1/servers/{core_id}/{server_id}/players` (sharing) */
	Rpc.make('RemovePlayers', {
		payload: { ...CoreServerId.fields, ...UserIds.fields },
		error: ApiFailure,
	}),
	/** `GET /v1/servers/{core_id}/{server_id}/invites` (sharing) */
	Rpc.make('ListPlayerLinks', {
		payload: CoreServerId,
		success: Schema.Array(InviteLink),
		error: ApiFailure,
	}),
	/** `POST /v1/servers/{core_id}/{server_id}/invites` (sharing) */
	Rpc.make('CreatePlayerLink', {
		payload: { ...CoreServerId.fields, ...NewPlayerLink.fields },
		success: CreatedId,
		error: ApiFailure,
	}),
	/** `DELETE /v1/servers/{core_id}/{server_id}/invites/{invite_id}` (sharing) */
	Rpc.make('DeletePlayerLink', { payload: ServerInviteId, error: ApiFailure }),
	/** `GET /friends` (social) */
	Rpc.make('ListFriends', { success: Schema.Array(UserFriend), error: ApiFailure }),
	/** `GET /friends/status` (social) */
	Rpc.make('ListFriendStatuses', { success: Schema.Array(UserStatus), error: ApiFailure }),
	/** `POST /friend/{id}` (social) */
	Rpc.make('AddFriend', { payload: UserRef, error: ApiFailure }),
	/** `DELETE /friend/{id}` (social) */
	Rpc.make('RemoveFriend', { payload: UserRef, error: ApiFailure }),
	/** `GET /blocks` (social) */
	Rpc.make('ListBlocks', { success: Schema.Array(Schema.String), error: ApiFailure }),
	/** `POST /block/{id}` (social) */
	Rpc.make('BlockUser', { payload: UserRef, error: ApiFailure }),
	/** `DELETE /block/{id}` (social) */
	Rpc.make('UnblockUser', { payload: UserRef, error: ApiFailure }),
	/** `PATCH /user/{id}` (social) */
	Rpc.make('EditUser', { payload: { ...UserRef.fields, ...UserUpdate.fields }, error: ApiFailure }),
	/** `DELETE /user/{id}` (social) */
	Rpc.make('DeleteUser', { payload: UserRef, error: ApiFailure }),
	/** `GET /user/{id}/preferences` (social) */
	Rpc.make('GetPreferences', { payload: UserRef, success: UserPreferences, error: ApiFailure }),
	/** `PATCH /user/{id}/preferences` (social) */
	Rpc.make('EditPreferences', {
		payload: { ...UserRef.fields, ...PreferencesUpdate.fields },
		success: UserPreferences,
		error: ApiFailure,
	}),
	/** `PATCH /user/{id}/icon` (social) */
	Rpc.make('ChangeAvatar', {
		payload: { ...UserRef.fields, ...IconFormat.fields, image: Schema.Uint8Array },
		error: ApiFailure,
	}),
	/** `DELETE /user/{id}/icon` (social) */
	Rpc.make('RemoveAvatar', { payload: UserRef, error: ApiFailure }),
	/** `GET /user/{id}/notifications` (social) */
	Rpc.make('ListUserNotifications', {
		payload: UserRef,
		success: Schema.Array(Notification),
		error: ApiFailure,
	}),
	/** `GET /notification/{id}` (social) */
	Rpc.make('GetNotification', {
		payload: NotificationRef,
		success: Notification,
		error: ApiFailure,
	}),
	/** `PATCH /notification/{id}` (social) */
	Rpc.make('ReadNotification', { payload: NotificationRef, error: ApiFailure }),
	/** `DELETE /notification/{id}` (social) */
	Rpc.make('DeleteNotification', { payload: NotificationRef, error: ApiFailure }),
	/** `GET /notifications` (social) */
	Rpc.make('GetNotifications', {
		payload: IdList,
		success: Schema.Array(Notification),
		error: ApiFailure,
	}),
	/** `PATCH /notifications` (social) */
	Rpc.make('ReadNotifications', { payload: IdList, error: ApiFailure }),
	/** `DELETE /notifications` (social) */
	Rpc.make('DeleteNotifications', { payload: IdList, error: ApiFailure }),
	/** `GET /session/list` (accounts) */
	Rpc.make('ListSessions', { success: Schema.Array(UserSession), error: ApiFailure }),
	/** `DELETE /session/{id}` (accounts) */
	Rpc.make('DeleteSession', { payload: SessionRef, error: ApiFailure }),
	/** `POST /auth/2fa/get_secret` (accounts) */
	Rpc.make('StartTwoFactorSetup', { success: TwoFactorSecret, error: ApiFailure }),
	/** `POST /auth/2fa` (accounts) */
	Rpc.make('EnableTwoFactor', { payload: TwoFactorSetup, success: BackupCodes, error: ApiFailure }),
	/** `DELETE /auth/2fa` (accounts) */
	Rpc.make('DisableTwoFactor', { payload: TwoFactorCode, error: ApiFailure }),
	/** `POST /auth/email/resend_verify` (accounts) */
	Rpc.make('ResendVerifyEmail', { error: ApiFailure }),
	/** `PATCH /auth/email` (accounts) */
	Rpc.make('ChangeEmail', { payload: EmailUpdate, error: ApiFailure }),
	/** `GET /user` (accounts) */
	Rpc.make('GetCurrentUser', { success: User, error: ApiFailure }),
	/** `PUT /admin/user/{id}/lock` (accounts) */
	Rpc.make('LockUser', { payload: { ...UserRef.fields, ...LockReason.fields }, error: ApiFailure }),
	/** `DELETE /admin/user/{id}/lock` (accounts) */
	Rpc.make('UnlockUser', { payload: UserRef, error: ApiFailure }),
	/** `DELETE /admin/user/{id}/sessions` (accounts) */
	Rpc.make('RevokeUserSessions', { payload: UserRef, error: ApiFailure }),
	/** `POST /admin/user/{id}/password-reset` (accounts) */
	Rpc.make('ForcePasswordReset', {
		payload: { ...UserRef.fields, ...ForcedPasswordReset.fields },
		error: ApiFailure,
	}),
	/** `DELETE /admin/user/{id}/2fa` (accounts) */
	Rpc.make('ResetUserTwoFactor', { payload: UserRef, error: ApiFailure }),
)

export const CoreRpcs = RpcGroup.make(
	/** `POST /core/state` (cores) */
	Rpc.make('ReportState', { payload: StateReport, error: ApiFailure }),
	/** `POST /core/storage` (cores) */
	Rpc.make('ReportStorage', { payload: StorageReport, success: StorageAnswer, error: ApiFailure }),
	/** `DELETE /core/players` (cores) */
	Rpc.make('ForgetPlayers', { payload: ForgottenServer, error: ApiFailure }),
	/** `DELETE /core` (cores) */
	Rpc.make('LeaveAccount', { error: ApiFailure }),
	/** `POST /core/shares` (cores) */
	Rpc.make('CreateServerShare', { payload: NewServerShare, success: CreatedId, error: ApiFailure }),
	/** `PATCH /core/shares/{id}` (cores) */
	Rpc.make('RenameServerShare', {
		payload: { ...SharedInstanceId.fields, ...SharedInstanceUpdate.fields },
		error: ApiFailure,
	}),
	/** `DELETE /core/shares/{id}` (cores) */
	Rpc.make('DeleteServerShare', { payload: SharedInstanceId, error: ApiFailure }),
	/** `PUT /core/shares/{id}/icon` (cores) */
	Rpc.make('SetServerShareIcon', {
		payload: { ...SharedInstanceId.fields, image: IconImage },
		error: ApiFailure,
	}),
	/** `PUT /core/shares/{id}/icon/generated` (cores) */
	Rpc.make('SetServerShareGeneratedIcon', {
		payload: { ...SharedInstanceId.fields, ...SharedIconConfig.fields },
		error: ApiFailure,
	}),
	/** `DELETE /core/shares/{id}/icon` (cores) */
	Rpc.make('RemoveServerShareIcon', { payload: SharedInstanceId, error: ApiFailure }),
	/** `POST /core/shares/{id}/versions` (cores) */
	Rpc.make('CreateServerShareVersion', {
		payload: { ...SharedInstanceId.fields, ...NewInstanceVersion.fields },
		success: InstanceVersion,
		error: ApiFailure,
	}),
	/** `GET /core/shares/{id}/versions` (cores) */
	Rpc.make('GetLatestShareVersion', {
		payload: SharedInstanceId,
		success: InstanceVersion,
		error: ApiFailure,
	}),
	/** `GET /core/shares/{id}/versions/{version}` (cores) */
	Rpc.make('GetShareVersion', {
		payload: InstanceVersionId,
		success: InstanceVersion,
		error: ApiFailure,
	}),
)

export const DevRpcs = RpcGroup.make(
	/** `POST /_dev/session` (dev) */
	Rpc.make('Session', { payload: ScenarioLogin, success: AuthSession, error: ApiFailure }),
	/** `GET /_dev/outbox` (dev) */
	Rpc.make('Outbox', { success: Schema.Array(OutboxEmail), error: ApiFailure }),
	/** `POST /_dev/sql` (dev) */
	Rpc.make('Sql', { payload: SqlStatement, success: SqlAnswer, error: ApiFailure }),
)

/**
 * Routes that stay plain HTTP: sockets the Durable Objects hold, images an `<img>` loads, the
 * ticket keys served as a static file, and the health check.
 */
export const http = {
	CheckHealth: endpoint('GET', '/health', { auth: 'none' }),
	Keys: endpoint('GET', '/core/keys.json', { auth: 'none', response: PublicKeys }),
	WaitForSignIn: endpoint('GET', '/core/auth/wait', {
		auth: 'core_key',
		response: Socket(Schema.String, Schema.Null),
	}),
	LinkCore: endpoint('GET', '/core/link', {
		auth: 'core_key',
		response: Socket(Introduction, Introduced),
	}),
	FriendsSocket: endpoint('GET', '/launcher_socket', {
		auth: 'account',
		query: SocketCode,
		response: Socket(FriendsSocketMessage, ClientToServerMessage),
	}),
	GetIcon: endpoint('GET', '/v1/icons/{id}/{upload}', {
		auth: 'none',
		params: IconUpload,
		response: Raw,
	}),
	GetAvatar: endpoint('GET', '/avatars/{user_id}/{revision}', {
		auth: 'none',
		params: AvatarRevision,
		response: Raw,
	}),
}

/** Stubs of labrinth routes Modrinth's Vue App calls. They go with that UI. */
export const labrinth = {
	GetGlobals: endpoint('GET', '/globals', { auth: 'none', response: Globals }),
	ListPasskeys: endpoint('GET', '/auth/passkey', {
		auth: 'account',
		response: Schema.Array(Never),
	}),
	ListUserProjects: endpoint('GET', '/user/{id}/projects', {
		auth: 'none',
		params: UserRef,
		response: Schema.Array(Never),
	}),
	ListUserOrganizations: endpoint('GET', '/user/{id}/organizations', {
		auth: 'none',
		params: UserRef,
		response: Schema.Array(Never),
	}),
	ListUserCollections: endpoint('GET', '/user/{id}/collections', {
		auth: 'none',
		params: UserRef,
		response: Schema.Array(Never),
	}),
	ListFollowedProjects: endpoint('GET', '/user/{id}/follows', {
		auth: 'account',
		params: UserRef,
		response: Schema.Array(Never),
	}),
	ListAllProjects: endpoint('GET', '/user/{id}/all-projects', {
		auth: 'account',
		params: UserRef,
		response: AllProjects,
	}),
}
