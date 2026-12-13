import * as Schema from 'effect/Schema'
import { Socket, Stream, endpoint } from './endpoint'
import { ApiError, ReleaseChannel, StoreUsage } from './protocol'
import { IconConfig } from '@modrinth/content-management'

/** The header a dangerous route's fresh ticket travels in. */
export const TICKET_HEADER = 'x-amberite-ticket'

export const Health = Schema.Struct({
	/** The `PROTOCOL_VERSION` the Core speaks. */
	protocol: Schema.Number,
	version: Schema.String,
	core_id: Schema.String,
})
export type Health = typeof Health.Type

export const ServerId = Schema.Struct({
	id: Schema.String,
})
export type ServerId = typeof ServerId.Type

export const SessionId = Schema.Struct({
	id: Schema.String,
})
export type SessionId = typeof SessionId.Type

export const OpStart = Schema.Struct({
	/** Made by the caller, unique among its running ops. */
	op: Schema.String,
})
export type OpStart = typeof OpStart.Type

export const CoreUser = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	avatar_url: Schema.NullOr(Schema.String),
})
export type CoreUser = typeof CoreUser.Type

export const NewSession = Schema.Struct({
	/** A ticket the backend signed for this Core, under five minutes old and never used. */
	ticket: Schema.String,
	/** Up to 64 characters. */
	device_name: Schema.String,
})
export type NewSession = typeof NewSession.Type

export const CoreSession = Schema.Struct({
	/** Public id for listing and revoking. Not the token. */
	id: Schema.String,
	user: CoreUser,
	device_name: Schema.String,
	created_at: Schema.String,
	/** Written at most once an hour. */
	last_used_at: Schema.String,
	/**
	 * The session ends at this time unless it is used before then; it never lasts past a year
	 * from `created_at`.
	 */
	expires_at: Schema.String,
	/** The session making this request. */
	current: Schema.Boolean,
})
export type CoreSession = typeof CoreSession.Type

export const SignedIn = Schema.Struct({
	/**
	 * 256 random bits, sent as the bearer. The Core stores only its hash, and the App keeps it in
	 * the OS keychain, out of the WebView.
	 */
	token: Schema.String,
	session: CoreSession,
})
export type SignedIn = typeof SignedIn.Type

export const SortOrder = Schema.Literals(['asc', 'desc'])
export type SortOrder = typeof SortOrder.Type

export const ActivityQuery = Schema.Struct({
	/** Only this server's entries. */
	server_id: Schema.optionalKey(Schema.String),
	/** An [`ActionLogFilter`] as JSON. */
	filter: Schema.optionalKey(Schema.String),
	/** At most 100. 50 when left out. */
	limit: Schema.optionalKey(Schema.Number),
	/** Entries to skip, for the next page. */
	offset: Schema.optionalKey(Schema.Number),
	/** Newest first when left out. */
	order: Schema.optionalKey(SortOrder),
	min_datetime: Schema.optionalKey(Schema.String),
	max_datetime: Schema.optionalKey(Schema.String),
})
export type ActivityQuery = typeof ActivityQuery.Type

export const ActionLogFilter = Schema.Struct({
	/** Ids of the users who acted. */
	users: Schema.optionalKey(Schema.Array(Schema.String)),
	/** [`Action`] names, as its `action` field holds them. */
	actions: Schema.optionalKey(Schema.Array(Schema.String)),
})
export type ActionLogFilter = typeof ActionLogFilter.Type

export const ActionUser = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('user'),
		user_id: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('cli'),
	}),
	Schema.Struct({
		type: Schema.Literal('schedule'),
	}),
	Schema.Struct({
		type: Schema.Literal('crash_restart'),
	}),
	Schema.Struct({
		type: Schema.Literal('core'),
	}),
])
export type ActionUser = typeof ActionUser.Type

export const CrashCause = Schema.Literals(['out_of_memory', 'killed', 'did_not_start'])
export type CrashCause = typeof CrashCause.Type

export const Action = Schema.Union([
	Schema.Struct({
		action: Schema.Literal('signed_in'),
		metadata: Schema.Struct({
			session_id: Schema.String,
			device_name: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('session_revoked'),
		metadata: Schema.Struct({
			session_id: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('server_created'),
	}),
	Schema.Struct({
		action: Schema.Literal('server_deleted'),
	}),
	Schema.Struct({
		action: Schema.Literal('server_started'),
	}),
	Schema.Struct({
		action: Schema.Literal('server_stopped'),
	}),
	Schema.Struct({
		action: Schema.Literal('server_restarted'),
	}),
	Schema.Struct({
		action: Schema.Literal('server_killed'),
	}),
	Schema.Struct({
		action: Schema.Literal('console_command_executed'),
		metadata: Schema.Struct({
			command: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('settings_changed'),
	}),
	Schema.Struct({
		action: Schema.Literal('content_changed'),
	}),
	Schema.Struct({
		action: Schema.Literal('backup_created'),
		metadata: Schema.Struct({
			id: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('backup_restored'),
		metadata: Schema.Struct({
			id: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('backup_deleted'),
		metadata: Schema.Struct({
			id: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('backup_renamed'),
		metadata: Schema.Struct({
			id: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('backup_downloaded'),
		metadata: Schema.Struct({
			id: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('world_downloaded'),
	}),
	Schema.Struct({
		action: Schema.Literal('eula_accepted'),
	}),
	Schema.Struct({
		action: Schema.Literal('core_updated'),
		metadata: Schema.Struct({
			version: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('core_rolled_back'),
		metadata: Schema.Struct({
			version: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('core_paired'),
	}),
	Schema.Struct({
		action: Schema.Literal('core_removed'),
	}),
	Schema.Struct({
		action: Schema.Literal('core_started'),
		metadata: Schema.Struct({
			version: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('server_crashed'),
		metadata: Schema.Struct({
			exit_code: Schema.NullOr(Schema.Number),
			/** Null when Core cannot tell. */
			cause: Schema.NullOr(CrashCause),
			/** The memory the server had. Null when the server is gone. */
			memory_mb: Schema.NullOr(Schema.Number),
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('server_frozen'),
	}),
	Schema.Struct({
		action: Schema.Literal('player_joined'),
		metadata: Schema.Struct({
			name: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('player_left'),
		metadata: Schema.Struct({
			name: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('backup_failed'),
		metadata: Schema.Struct({
			id: Schema.String,
			error: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('connection_lost'),
		metadata: Schema.Struct({
			problem: Schema.String,
		}),
	}),
	Schema.Struct({
		action: Schema.Literal('connection_restored'),
	}),
])
export type Action = typeof Action.Type

export const EventLevel = Schema.Literals(['info', 'warning', 'problem'])
export type EventLevel = typeof EventLevel.Type

export const ActionEntry = Schema.Struct({
	/** Larger for later entries. */
	id: Schema.Number,
	actor: ActionUser,
	action: Action,
	level: EventLevel,
	/** Null for actions on the Core itself. */
	server_id: Schema.NullOr(Schema.String),
	timestamp: Schema.String,
})
export type ActionEntry = typeof ActionEntry.Type

export const UserResp = Schema.Struct({
	username: Schema.String,
	avatar_url: Schema.NullOr(Schema.String),
})
export type UserResp = typeof UserResp.Type

export const ActionLogResponse = Schema.Struct({
	data: Schema.Array(ActionEntry),
	/** Pass as `offset` for the next page. Null on the last page. */
	next_offset: Schema.NullOr(Schema.Number),
	/** Every user `data` names, by id. */
	users: Schema.Record(Schema.String, UserResp),
})
export type ActionLogResponse = typeof ActionLogResponse.Type

export const EventLogQuery = Schema.Struct({
	/** Entries at or after this time. */
	from: Schema.optionalKey(Schema.String),
	/** Entries before this time. */
	to: Schema.optionalKey(Schema.String),
	/** Only this server's entries. */
	server_id: Schema.optionalKey(Schema.String),
	/** Only entries at the problem level. */
	problems_only: Schema.optionalKey(Schema.Boolean),
	/** At most 1000. 100 when left out. */
	limit: Schema.optionalKey(Schema.Number),
	/** Newest first when left out. */
	order: Schema.optionalKey(SortOrder),
	/** The previous page's `next`: the entries after it, in `order`. */
	cursor: Schema.optionalKey(Schema.Number),
	/**
	 * Only entries written after the one with this id, in the order they were written, which
	 * is not always the order of their times. For following the log; `order` and `cursor`
	 * are ignored.
	 */
	after: Schema.optionalKey(Schema.Number),
})
export type EventLogQuery = typeof EventLogQuery.Type

export const EventLogPage = Schema.Struct({
	/** By time, in the order the query asked. */
	data: Schema.Array(ActionEntry),
	/** Pass as `cursor` for the next page. Null on the last page. */
	next: Schema.NullOr(Schema.Number),
	/** Every user `data` names, by id. */
	users: Schema.Record(Schema.String, UserResp),
})
export type EventLogPage = typeof EventLogPage.Type

export const PairingStatus = Schema.Struct({
	paired: Schema.Boolean,
	/** The owner's name while paired. */
	owner: Schema.NullOr(Schema.String),
	/**
	 * The code to enter in the App, like `MZUX-D576`. Null once paired, and while the Core is
	 * still getting one from Amberite.
	 */
	code: Schema.NullOr(Schema.String),
	expires_at: Schema.NullOr(Schema.String),
})
export type PairingStatus = typeof PairingStatus.Type

export const Topic = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('instance'),
		id: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('installs'),
	}),
	Schema.Struct({
		type: Schema.Literal('console'),
		id: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('server'),
		id: Schema.String,
	}),
	Schema.Struct({
		type: Schema.Literal('servers'),
	}),
	Schema.Struct({
		type: Schema.Literal('backups'),
		id: Schema.String,
	}),
])
export type Topic = typeof Topic.Type

export const ClientMessage = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('subscribe'),
		topic: Topic,
	}),
	Schema.Struct({
		type: Schema.Literal('unsubscribe'),
		topic: Topic,
	}),
])
export type ClientMessage = typeof ClientMessage.Type

export const PowerState = Schema.Literals(['running', 'stopped', 'starting', 'stopping', 'crashed'])
export type PowerState = typeof PowerState.Type

export const BackupTask = Schema.Literals(['create', 'restore'])
export type BackupTask = typeof BackupTask.Type

export const BackupTaskState = Schema.Literals(['ongoing', 'done', 'failed'])
export type BackupTaskState = typeof BackupTaskState.Type

export const CoreEvent = Schema.Union([
	Schema.Struct({
		type: Schema.Literal('power_state'),
		payload: Schema.Struct({
			server: Schema.String,
			state: PowerState,
		}),
	}),
	Schema.Struct({
		type: Schema.Literal('uptime'),
		payload: Schema.Struct({
			server: Schema.String,
			uptime: Schema.Number,
		}),
	}),
	Schema.Struct({
		type: Schema.Literal('backup_progress'),
		payload: Schema.Struct({
			server: Schema.String,
			id: Schema.String,
			task: BackupTask,
			state: BackupTaskState,
			progress: Schema.Number,
			start_time: Schema.NullOr(Schema.Number),
			finish_time: Schema.NullOr(Schema.Number),
		}),
	}),
	Schema.Struct({
		type: Schema.Literal('server_changed'),
		payload: Schema.Struct({
			server: Schema.String,
		}),
	}),
	Schema.Struct({
		type: Schema.Literal('op_ended'),
		payload: Schema.Struct({
			op: Schema.String,
			error: Schema.NullOr(ApiError),
		}),
	}),
	Schema.Struct({
		type: Schema.Literal('resync'),
	}),
	Schema.Struct({
		type: Schema.Literal('subscribe_failed'),
		payload: Schema.Struct({
			topic: Topic,
			error: ApiError,
		}),
	}),
])
export type CoreEvent = typeof CoreEvent.Type

export const JoinAddress = Schema.Struct({
	ip: Schema.String,
	port: Schema.Number,
})
export type JoinAddress = typeof JoinAddress.Type

export const Net = Schema.Struct({
	/**
	 * With `port`, where players join from the internet: the router's address when it forwarded
	 * another port than the game port, otherwise the Core's.
	 */
	ip: Schema.NullOr(Schema.String),
	port: Schema.Number,
	/** Where the server is on the internet, while it runs and is forwarded or public. */
	outside: Schema.NullOr(JoinAddress),
	/** The port the server listens on. */
	game_port: Schema.Number,
})
export type Net = typeof Net.Type

export const Status = Schema.Literals(['installing', 'available'])
export type Status = typeof Status.Type

export const Loader = Schema.Literals(['Vanilla', 'Fabric', 'Quilt', 'Forge', 'NeoForge', 'Paper'])
export type Loader = typeof Loader.Type

export const UpstreamKind = Schema.Literal('modpack')
export type UpstreamKind = typeof UpstreamKind.Type

export const Upstream = Schema.Struct({
	kind: UpstreamKind,
	project_id: Schema.String,
	version_id: Schema.String,
})
export type Upstream = typeof Upstream.Type

export const Flows = Schema.Struct({
	intro: Schema.Boolean,
})
export type Flows = typeof Flows.Type

export const ServerIcon = Schema.Struct({
	/** The image's content hash: a new icon has a new one. */
	hash: Schema.String,
	/** Set when the icon editor drew it. */
	config: Schema.NullOr(IconConfig),
})
export type ServerIcon = typeof ServerIcon.Type

export const ServerPower = Schema.Literals([
	'stopped',
	'starting',
	'running',
	'stopping',
	'crashed',
	'killed',
])
export type ServerPower = typeof ServerPower.Type

export const LinkedPackState = Schema.Literals([
	'up_to_date',
	'downloading',
	'pending',
	'applying',
	'failed',
])
export type LinkedPackState = typeof LinkedPackState.Type

export const LinkedInstance = Schema.Struct({
	/** The App's id for the instance. */
	id: Schema.String,
	name: Schema.String,
	state: LinkedPackState,
	error: Schema.NullOr(Schema.String),
	shared_instance_id: Schema.NullOr(Schema.String),
	/** The version of the instance's share the server runs. */
	version: Schema.NullOr(Schema.Number),
})
export type LinkedInstance = typeof LinkedInstance.Type

export const UploadedModpack = Schema.Struct({
	name: Schema.NullOr(Schema.String),
	version_number: Schema.NullOr(Schema.String),
})
export type UploadedModpack = typeof UploadedModpack.Type

export const Reach = Schema.Literals(['reachable', 'unverified', 'unreachable'])
export type Reach = typeof Reach.Type

export const ReachabilityCheck = Schema.Struct({
	/** Null when the test was not run or could not tell. */
	passed: Schema.NullOr(Schema.Boolean),
	text: Schema.String,
})
export type ReachabilityCheck = typeof ReachabilityCheck.Type

export const ReachabilityReport = Schema.Struct({
	state: Reach,
	/** The cause in one line. */
	title: Schema.String,
	/** The one thing to do next, when there is something. */
	next_step: Schema.NullOr(Schema.String),
	/** Each test, in order. */
	checks: Schema.Array(ReachabilityCheck),
	found: Schema.Array(Schema.String),
	/** Every step of the fix, `next_step` first. */
	fix: Schema.Array(Schema.String),
	checked_at: Schema.String,
})
export type ReachabilityReport = typeof ReachabilityReport.Type

export const Server = Schema.Struct({
	server_id: Schema.String,
	name: Schema.String,
	/** Null until the Core is paired. */
	owner_id: Schema.NullOr(Schema.String),
	net: Net,
	status: Status,
	/** Null until something is installed. */
	loader: Schema.NullOr(Loader),
	loader_version: Schema.NullOr(Schema.String),
	mc_version: Schema.NullOr(Schema.String),
	/** The Modrinth pack it runs, if any. */
	upstream: Schema.NullOr(Upstream),
	/** `intro` is set while nothing is installed: the server is not set up yet. */
	flows: Flows,
	icon: Schema.NullOr(ServerIcon),
	power_state: ServerPower,
	/** The App instance it follows. */
	linked_instance: Schema.NullOr(LinkedInstance),
	/**
	 * The `.mrpack` it was set up from by upload, whose files it keeps apart as a Modrinth pack's.
	 * A share cannot carry one, so the server is unlinked from it before it is shared.
	 */
	uploaded_modpack: Schema.NullOr(UploadedModpack),
	/** The share it reads: its instance's when it follows one, else its own once it is shared. */
	shared_instance_id: Schema.NullOr(Schema.String),
	/** Whether players can join from the internet. Null while it does not run. */
	reachability: Schema.NullOr(ReachabilityReport),
	/** Who is online. Null while it does not run. */
	players: Schema.NullOr(Schema.Array(Schema.String)),
	/** The most memory it may use. */
	memory_mb: Schema.Number,
	/**
	 * The memory its Java uses now. Null while it does not run, and until the Core has
	 * measured it.
	 */
	memory_used_mb: Schema.NullOr(Schema.Number),
	/**
	 * The CPU its Java uses now, as a percent of all the machine's threads. Null while it does
	 * not run, and until the Core has measured it twice, a few seconds after it starts.
	 */
	cpu_percent: Schema.NullOr(Schema.Number),
	created_at: Schema.String,
	update_channel: ReleaseChannel,
	/** The owner accepted the Minecraft EULA for every server on this Core. None starts before. */
	eula_accepted: Schema.Boolean,
})
export type Server = typeof Server.Type

export const NewServer = Schema.Struct({
	/** 1 to 64 characters. */
	name: Schema.String,
})
export type NewServer = typeof NewServer.Type

export const ServerUpdate = Schema.Struct({
	/** 1 to 64 characters, trimmed. */
	name: Schema.NullOr(Schema.String),
	update_channel: Schema.NullOr(ReleaseChannel),
})
export type ServerUpdate = typeof ServerUpdate.Type

export const PowerAction = Schema.Literals(['Start', 'Stop', 'Restart', 'Kill'])
export type PowerAction = typeof PowerAction.Type

export const PowerChange = Schema.Struct({
	action: PowerAction,
	/** The long op's id (see [`OpStart`](super::OpStart)). */
	op: Schema.String,
})
export type PowerChange = typeof PowerChange.Type

export const LoaderInstall = Schema.Struct({
	loader: Loader,
	/** Null for the newest. */
	loader_version: Schema.NullOr(Schema.String),
	game_version: Schema.String,
	/** The long op's id (see [`OpStart`](super::OpStart)). */
	op: Schema.String,
})
export type LoaderInstall = typeof LoaderInstall.Type

export const SharePush = Schema.Struct({
	/**
	 * Files to send with this version. Files sent earlier stay shared while the server has
	 * them, unless they are in `removed_paths`.
	 */
	file_paths: Schema.Array(Schema.String),
	removed_paths: Schema.Array(Schema.String),
	/** Restart a running server once the version is out. */
	restart: Schema.Boolean,
})
export type SharePush = typeof SharePush.Type

export const SharedServer = Schema.Struct({
	shared_instance_id: Schema.String,
	version: Schema.NullOr(Schema.Number),
	restarted: Schema.Boolean,
})
export type SharedServer = typeof SharedServer.Type

export const FollowedInstance = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
})
export type FollowedInstance = typeof FollowedInstance.Type

export const InstanceFollow = Schema.Struct({
	instance: FollowedInstance,
	/** The instance's share, whose latest version the server applies. */
	shared_instance_id: Schema.String,
	/** Stop a running server to apply the version now, and start it again after. */
	restart: Schema.Boolean,
})
export type InstanceFollow = typeof InstanceFollow.Type

export const RuntimeOptions = Schema.Struct({
	/** The Java major it runs. Null until installed. */
	java_version: Schema.NullOr(Schema.Number),
	/** The command line it runs, as people read it. Null until installed. */
	original_invocation: Schema.NullOr(Schema.String),
})
export type RuntimeOptions = typeof RuntimeOptions.Type

export const PatchRuntimeOptions = Schema.Struct({
	/**
	 * A Java major the Core installs (8, 11, 17, 21 or 25), or null for the one the Minecraft
	 * version needs.
	 */
	java_version: Schema.NullOr(Schema.Number),
})
export type PatchRuntimeOptions = typeof PatchRuntimeOptions.Type

export const KnownPropertiesFields = Schema.Struct({
	allow_cheats: Schema.optionalKey(Schema.NullOr(Schema.String)),
	allow_flight: Schema.optionalKey(Schema.NullOr(Schema.String)),
	difficulty: Schema.optionalKey(Schema.NullOr(Schema.String)),
	enforce_whitelist: Schema.optionalKey(Schema.NullOr(Schema.String)),
	force_gamemode: Schema.optionalKey(Schema.NullOr(Schema.String)),
	gamemode: Schema.optionalKey(Schema.NullOr(Schema.String)),
	generate_structures: Schema.optionalKey(Schema.NullOr(Schema.String)),
	generator_settings: Schema.optionalKey(Schema.NullOr(Schema.String)),
	hardcore: Schema.optionalKey(Schema.NullOr(Schema.String)),
	level_seed: Schema.optionalKey(Schema.NullOr(Schema.String)),
	level_type: Schema.optionalKey(Schema.NullOr(Schema.String)),
	max_players: Schema.optionalKey(Schema.NullOr(Schema.String)),
	max_tick_time: Schema.optionalKey(Schema.NullOr(Schema.String)),
	motd: Schema.optionalKey(Schema.NullOr(Schema.String)),
	pause_when_empty_seconds: Schema.optionalKey(Schema.NullOr(Schema.String)),
	player_idle_timeout: Schema.optionalKey(Schema.NullOr(Schema.String)),
	require_resource_pack: Schema.optionalKey(Schema.NullOr(Schema.String)),
	resource_pack: Schema.optionalKey(Schema.NullOr(Schema.String)),
	resource_pack_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
	resource_pack_sha1: Schema.optionalKey(Schema.NullOr(Schema.String)),
	simulation_distance: Schema.optionalKey(Schema.NullOr(Schema.String)),
	spawn_protection: Schema.optionalKey(Schema.NullOr(Schema.String)),
	sync_chunk_writes: Schema.optionalKey(Schema.NullOr(Schema.String)),
	view_distance: Schema.optionalKey(Schema.NullOr(Schema.String)),
	white_list: Schema.optionalKey(Schema.NullOr(Schema.String)),
})
export type KnownPropertiesFields = typeof KnownPropertiesFields.Type

export const PropertiesFields = Schema.Struct({
	known: KnownPropertiesFields,
	custom: Schema.Record(Schema.String, Schema.String),
})
export type PropertiesFields = typeof PropertiesFields.Type

export const PatchPropertiesFields = Schema.Struct({
	known: Schema.optionalKey(KnownPropertiesFields),
	custom: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
})
export type PatchPropertiesFields = typeof PatchPropertiesFields.Type

export const BackupRef = Schema.Struct({
	/** The server. */
	id: Schema.String,
	backup_id: Schema.String,
})
export type BackupRef = typeof BackupRef.Type

export const OperationRef = Schema.Struct({
	/** The server. */
	id: Schema.String,
	operation_id: Schema.Number,
})
export type OperationRef = typeof OperationRef.Type

export const OperationType = Schema.Literals(['create', 'restore'])
export type OperationType = typeof OperationType.Type

export const UserInfo = Schema.Struct({
	id: Schema.String,
	username: Schema.String,
	avatar_url: Schema.NullOr(Schema.String),
})
export type UserInfo = typeof UserInfo.Type

export const ActiveOperation = Schema.Struct({
	backup_id: Schema.String,
	operation_type: OperationType,
	operation_id: Schema.Number,
	scheduled_for: Schema.String,
	started_at: Schema.NullOr(Schema.String),
	/** Who started it. Null for the schedule and the Core's own backups. */
	user_info: Schema.NullOr(UserInfo),
})
export type ActiveOperation = typeof ActiveOperation.Type

export const BackupStatus = Schema.Literals(['pending', 'in_progress', 'error', 'done'])
export type BackupStatus = typeof BackupStatus.Type

export const OperationState = Schema.Literals([
	'pending',
	'ongoing',
	'completed',
	'cancelled',
	'failed',
])
export type OperationState = typeof OperationState.Type

export const BackupOperation = Schema.Struct({
	operation_type: OperationType,
	operation_id: Schema.Number,
	state: OperationState,
	scheduled_for: Schema.String,
	started_at: Schema.NullOr(Schema.String),
	completed_at: Schema.NullOr(Schema.String),
	error: Schema.NullOr(Schema.String),
	/** It ended and nobody dismissed it yet. */
	should_prompt: Schema.Boolean,
	user_info: Schema.NullOr(UserInfo),
})
export type BackupOperation = typeof BackupOperation.Type

export const Backup = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	created_at: Schema.String,
	status: BackupStatus,
	/** Bytes of its file. Null until it is made. */
	size: Schema.NullOr(Schema.Number),
	/** Made by the schedule, or before a pack update or a restore. */
	automated: Schema.Boolean,
	/** Set on scheduled backups that hold a slot: when later scheduled backups push it out. */
	rotates_at: Schema.optionalKey(Schema.String),
	/** Its operations, newest first. */
	history: Schema.Array(BackupOperation),
})
export type Backup = typeof Backup.Type

export const BackupOptions = Schema.Struct({
	split_automatic: Schema.Number,
	split_manual: Schema.Number,
	limit: Schema.Number,
	/** Hours between scheduled backups. */
	interval: Schema.Number,
})
export type BackupOptions = typeof BackupOptions.Type

export const BackupsQueue = Schema.Struct({
	/** Operations queued or running, oldest first. */
	active_operations: Schema.Array(ActiveOperation),
	/** Newest first. */
	backups: Schema.Array(Backup),
	options: BackupOptions,
	/** Null while scheduled backups are off. */
	next_auto_backup_at: Schema.NullOr(Schema.String),
	/** Manual backups that hold a slot. None can be made once this reaches `split_manual`. */
	manual_count: Schema.Number,
	/** Scheduled backups that hold a slot. The oldest go once this passes `split_automatic`. */
	auto_count: Schema.Number,
})
export type BackupsQueue = typeof BackupsQueue.Type

export const PatchBackupOptions = Schema.Struct({
	/** 0 turns scheduled backups off. */
	split_automatic: Schema.optionalKey(Schema.Number),
	split_manual: Schema.optionalKey(Schema.Number),
	/** Hourly at most, every 744 hours at least. */
	interval: Schema.optionalKey(Schema.Number),
})
export type PatchBackupOptions = typeof PatchBackupOptions.Type

export const RotationAck = Schema.Struct({
	/**
	 * Keeping fewer scheduled backups than there are deletes the oldest. Without this the change
	 * is only described; with it, it is the owner's dangerous action.
	 */
	ar: Schema.optionalKey(Schema.Boolean),
})
export type RotationAck = typeof RotationAck.Type

export const PatchBackupOptionsResponse = Schema.Struct({
	applied: Schema.Boolean,
	/** The scheduled backups the change deletes, or deleted once applied. */
	backup_ids: Schema.Array(Schema.String),
})
export type PatchBackupOptionsResponse = typeof PatchBackupOptionsResponse.Type

export const BackupRequest = Schema.Struct({
	/** 1 to 64 characters. */
	name: Schema.String,
})
export type BackupRequest = typeof BackupRequest.Type

export const PostBackupResponse = Schema.Struct({
	id: Schema.String,
})
export type PostBackupResponse = typeof PostBackupResponse.Type

export const PatchBackup = Schema.Struct({
	name: Schema.String,
})
export type PatchBackup = typeof PatchBackup.Type

export const DeleteManyBackupRequest = Schema.Struct({
	backup_ids: Schema.Array(Schema.String),
})
export type DeleteManyBackupRequest = typeof DeleteManyBackupRequest.Type

export const Channel = Schema.Literals(['stable', 'beta', 'alpha'])
export type Channel = typeof Channel.Type

export const FailedTrial = Schema.Literals(['not_started', 'exited', 'no_answer'])
export type FailedTrial = typeof FailedTrial.Type

export const UpdateStatus = Schema.Struct({
	/** The running version. */
	version: Schema.String,
	/**
	 * Which release files this Core installs, such as `linux-x64`. Null on a platform Copal is
	 * not released for, which cannot update.
	 */
	target: Schema.NullOr(Schema.String),
	channel: Channel,
	/** Updates install by themselves. Off: only when the owner asks. */
	auto_update: Schema.Boolean,
	/** The newest release on the channel, as of the last check. */
	latest: Schema.NullOr(Schema.String),
	/** `latest` is newer than the running version. */
	update_available: Schema.Boolean,
	checked_at: Schema.NullOr(Schema.String),
	/** Why the last check failed. */
	check_error: Schema.NullOr(Schema.String),
	/** The version a rollback goes back to. */
	previous: Schema.NullOr(Schema.String),
	/**
	 * The last version that was tried here, failed its trial, and was rolled back from. While
	 * it is the newest release, `update_available` is false and applying it needs `retry`.
	 */
	failed: Schema.NullOr(Schema.String),
	/** How `failed` failed. Null when an older launcher did not record it. */
	failed_reason: Schema.NullOr(FailedTrial),
})
export type UpdateStatus = typeof UpdateStatus.Type

export const UpdateSettings = Schema.Struct({
	channel: Schema.optionalKey(Channel),
	auto_update: Schema.optionalKey(Schema.Boolean),
})
export type UpdateSettings = typeof UpdateSettings.Type

export const ApplyUpdate = Schema.Struct({
	/** Install the channel's release even when it is older. Only the copal CLI may. */
	allow_downgrade: Schema.optionalKey(Schema.Boolean),
	/** Install the channel's release even when it already failed its trial on this Core. */
	retry: Schema.optionalKey(Schema.Boolean),
})
export type ApplyUpdate = typeof ApplyUpdate.Type

export const Restarting = Schema.Struct({
	/** The version the Core restarts into. */
	version: Schema.String,
})
export type Restarting = typeof Restarting.Type

export const StorageSettings = Schema.Struct({
	/** Offer storage to other people's shares. Off, the Core runs privately. */
	enabled: Schema.optionalKey(Schema.Boolean),
	/** The most the store may hold. */
	cap: Schema.optionalKey(Schema.Number),
	/** The most it may serve a day. */
	egress_cap: Schema.optionalKey(Schema.Number),
})
export type StorageSettings = typeof StorageSettings.Type

export const StorageStatus = Schema.Struct({
	/** Offers storage to other people's shares. Off, the Core runs privately. */
	enabled: Schema.Boolean,
	cap: Schema.Number,
	egress_cap: Schema.Number,
	/** What the stored versions take, counting each object once. */
	used: Schema.Number,
	/** Free on the store's disk. */
	free: Schema.Number,
	/** Served today, UTC. */
	egress_today: Schema.Number,
	/** The Core is installed as a service. The pool places shares only on Cores that are. */
	service: Schema.Boolean,
	/** Versions the store holds. */
	versions: Schema.Number,
})
export type StorageStatus = typeof StorageStatus.Type

export const Eula = Schema.Struct({
	/** The EULA's address. */
	url: Schema.String,
	/** Null until the owner accepts it. */
	accepted_at: Schema.NullOr(Schema.String),
})
export type Eula = typeof Eula.Type

export const LogsQuery = Schema.Struct({
	/** The most lines, keeping the newest. At most 5000. 100 when left out. */
	lines: Schema.optionalKey(Schema.Number),
	/**
	 * Lines at or after this time, from every daily log Core keeps. Without `from` or `to`,
	 * the end of the newest log.
	 */
	from: Schema.optionalKey(Schema.String),
	/** Lines before this time. */
	to: Schema.optionalKey(Schema.String),
})
export type LogsQuery = typeof LogsQuery.Type

export const CoreLogs = Schema.Struct({
	/** Oldest first. */
	lines: Schema.Array(Schema.String),
	/** Older lines were left out to keep to `lines`. */
	more: Schema.Boolean,
})
export type CoreLogs = typeof CoreLogs.Type

export const Machine = Schema.Struct({
	/** This machine's memory. Null when the OS does not say. */
	memory_mb: Schema.NullOr(Schema.Number),
	/** The memory in use on this machine now, by anything. Null until the Core has measured it. */
	memory_used_mb: Schema.NullOr(Schema.Number),
	/** This machine's CPU threads. */
	cpus: Schema.Number,
	/**
	 * The CPU in use on this machine now, as a percent of all its threads. Null until the Core
	 * has measured it, a few seconds after it starts.
	 */
	cpu_percent: Schema.NullOr(Schema.Number),
	/** The memory every server together may use. */
	assigned_mb: Schema.Number,
	/** Set when the servers together may use more than the machine has. */
	warning: Schema.NullOr(Schema.String),
	/**
	 * Whether the Core's store can be reached from the internet, on the Core's TCP port. The
	 * App reaches the API over Connect and does not need that port.
	 */
	store_reachability: Schema.NullOr(ReachabilityReport),
})
export type Machine = typeof Machine.Type

export const CheckState = Schema.Literals(['ok', 'warn', 'fail', 'skip'])
export type CheckState = typeof CheckState.Type

export const CheckDetail = Schema.Struct({
	label: Schema.String,
	value: Schema.String,
})
export type CheckDetail = typeof CheckDetail.Type

export const DoctorCheck = Schema.Struct({
	/** One lowercase word that names the check, such as `pairing`. */
	name: Schema.String,
	state: CheckState,
	/** What was found, in one line. */
	summary: Schema.String,
	/** The facts behind the summary. */
	details: Schema.Array(CheckDetail),
	/** What to do about it, first step first. Empty when nothing is wrong. */
	fix: Schema.Array(Schema.String),
})
export type DoctorCheck = typeof DoctorCheck.Type

export const Doctor = Schema.Struct({
	/** The Core's port, which the firewall must let in: TCP and UDP. */
	port: Schema.Number,
	/** Installed as a service. False for a Core someone runs by hand. */
	installed: Schema.Boolean,
	checks: Schema.Array(DoctorCheck),
})
export type Doctor = typeof Doctor.Type

export const ServerUsage = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	/** The world folders: the level `server.properties` names, its Nether and its End. */
	world: Schema.Number,
	/** The rest of the server's folder, without the content it links to. */
	other_files: Schema.Number,
	/** Everything in the server's backup folder. */
	backups: Schema.Number,
	backup_count: Schema.Number,
	/** When the oldest backup was made. Null without backups. */
	oldest_backup: Schema.NullOr(Schema.String),
	/** Backups made more than 30 days ago, but never the newest: `storage clean` removes these. */
	old_backups: Schema.Number,
	old_backup_ids: Schema.Array(Schema.String),
})
export type ServerUsage = typeof ServerUsage.Type

export const DiskUsage = Schema.Struct({
	/** The size of the disk the data folder is on. */
	total: Schema.Number,
	free: Schema.Number,
	servers: Schema.Array(ServerUsage),
	/** The mods, packs, game files and Java the servers link to, each file once. */
	content: StoreUsage,
	/** The shared files the store holds. */
	shared: Schema.Number,
})
export type DiskUsage = typeof DiskUsage.Type

export const Weekday = Schema.Literals([
	'monday',
	'tuesday',
	'wednesday',
	'thursday',
	'friday',
	'saturday',
	'sunday',
])
export type Weekday = typeof Weekday.Type

export const Schedule = Schema.Union([
	Schema.Struct({
		every: Schema.Literal('daily'),
		at: Schema.String,
	}),
	Schema.Struct({
		every: Schema.Literal('weekly'),
		on: Weekday,
		at: Schema.String,
	}),
])
export type Schedule = typeof Schedule.Type

export const Restarts = Schema.Struct({
	/** Start the server again after a crash. On by default. */
	crash: Schema.Boolean,
	/** A restart at a set time, with an in-game countdown. */
	schedule: Schema.NullOr(Schedule),
	/**
	 * Experimental: restart once nobody is online and the server has run this many hours,
	 * after a minute's warning in the game.
	 */
	smart_after_hours: Schema.NullOr(Schema.Number),
})
export type Restarts = typeof Restarts.Type

export const Performance = Schema.Struct({
	/** The most memory Java may use. Java starts with less and grows to it. */
	memory_mb: Schema.Number,
	/** The JVM flags the server starts with. */
	flags: Schema.Array(Schema.String),
	/** `flags` are the server's own rather than the Core's tuned ones. */
	custom_flags: Schema.Boolean,
	restarts: Restarts,
})
export type Performance = typeof Performance.Type

export const Memory = Schema.Struct({
	memory_mb: Schema.Number,
})
export type Memory = typeof Memory.Type

export const JvmFlags = Schema.Struct({
	/** The server's own flags, each starting with `-`. Null goes back to the tuned ones. */
	flags: Schema.NullOr(Schema.Array(Schema.String)),
})
export type JvmFlags = typeof JvmFlags.Type

export const ConsoleCommand = Schema.Struct({
	/** One line, as typed into the server console, such as `say hello`. */
	command: Schema.String,
})
export type ConsoleCommand = typeof ConsoleCommand.Type

export const JavaPath = Schema.Struct({
	path: Schema.NullOr(Schema.String),
})
export type JavaPath = typeof JavaPath.Type

export const Crash = Schema.Struct({
	at: Schema.String,
	exit_code: Schema.NullOr(Schema.Number),
	/** The console lines before the crash. */
	last_lines: Schema.String,
})
export type Crash = typeof Crash.Type

export const ServerInsight = Schema.Struct({
	/**
	 * Who is online, from the Core's health check and join and leave lines. Empty while the
	 * server does not run.
	 */
	players: Schema.Array(Schema.String),
	/**
	 * The health check answered this run, so `players` is checked, not only what join and
	 * leave lines said.
	 */
	players_checked: Schema.Boolean,
	/**
	 * The server stopped answering the Core's health check, so it is probably frozen. Offer a
	 * restart.
	 */
	frozen: Schema.Boolean,
	/** The server's last answer to the health check. */
	answered_at: Schema.NullOr(Schema.String),
	/** The Core stopped starting the server again after it crashed 3 times in 10 minutes. */
	crash_restart_stopped: Schema.Boolean,
	/** The last crash, with the console lines before it. */
	last_crash: Schema.NullOr(Crash),
	/**
	 * Whether players can join from the internet. Null while the server does not run or has
	 * not been checked yet.
	 */
	reachability: Schema.NullOr(ReachabilityReport),
})
export type ServerInsight = typeof ServerInsight.Type

/** A Core's own routes. */
export const core = {
	CheckHealth: endpoint('GET', '/health', { auth: 'none', response: Health }),
	EventSocket: endpoint('GET', '/events', {
		auth: 'session',
		response: Socket(CoreEvent, ClientMessage),
	}),
	SignIn: endpoint('POST', '/sessions', { auth: 'none', body: NewSession, response: SignedIn }),
	ListSessions: endpoint('GET', '/sessions', {
		auth: 'session',
		response: Schema.Array(CoreSession),
	}),
	SignOut: endpoint('DELETE', '/sessions/current', { auth: 'session' }),
	RevokeSession: endpoint('DELETE', '/sessions/{id}', {
		auth: 'session',
		params: SessionId,
		dangerous: true,
	}),
	ListActivity: endpoint('GET', '/activity', {
		auth: 'session',
		query: ActivityQuery,
		response: ActionLogResponse,
	}),
	ListEventLog: endpoint('GET', '/event-log', {
		auth: 'session',
		query: EventLogQuery,
		response: EventLogPage,
	}),
	GetPairing: endpoint('GET', '/pairing', { auth: 'session', response: PairingStatus }),
	RequestPairingCode: endpoint('POST', '/pairing/code', {
		auth: 'session',
		response: PairingStatus,
	}),
	Unpair: endpoint('DELETE', '/pairing', { auth: 'session', dangerous: true }),
	GetUpdate: endpoint('GET', '/update', { auth: 'session', response: UpdateStatus }),
	ChangeUpdateSettings: endpoint('PATCH', '/update', {
		auth: 'session',
		body: UpdateSettings,
		response: UpdateStatus,
		dangerous: true,
	}),
	CheckForUpdate: endpoint('POST', '/update/check', { auth: 'session', response: UpdateStatus }),
	InstallUpdate: endpoint('POST', '/update/apply', {
		auth: 'session',
		body: ApplyUpdate,
		response: Restarting,
		dangerous: true,
		untimed: true,
	}),
	RollBack: endpoint('POST', '/update/rollback', {
		auth: 'session',
		response: Restarting,
		dangerous: true,
	}),
	GetStorage: endpoint('GET', '/storage', { auth: 'session', response: StorageStatus }),
	ChangeStorage: endpoint('PATCH', '/storage', {
		auth: 'session',
		body: StorageSettings,
		response: StorageStatus,
	}),
	GetEula: endpoint('GET', '/eula', { auth: 'session', response: Eula }),
	AcceptEula: endpoint('POST', '/eula', { auth: 'session', response: Eula }),
	GetLogs: endpoint('GET', '/logs', { auth: 'session', query: LogsQuery, response: CoreLogs }),
	GetMachine: endpoint('GET', '/machine', { auth: 'session', response: Machine }),
	GetDoctor: endpoint('GET', '/doctor', { auth: 'session', response: Doctor, untimed: true }),
	GetDiskUsage: endpoint('GET', '/disk', { auth: 'session', response: DiskUsage, untimed: true }),
	CleanContent: endpoint('POST', '/disk/content/cleanup', {
		auth: 'session',
		response: Schema.Number,
	}),
	SetContentKeepLimit: endpoint('PUT', '/disk/content/keep-limit', {
		auth: 'session',
		body: Schema.Number,
	}),
	ListServers: endpoint('GET', '/servers', { auth: 'session', response: Schema.Array(Server) }),
	CreateServer: endpoint('POST', '/servers', {
		auth: 'session',
		body: NewServer,
		response: ServerId,
	}),
	GetServer: endpoint('GET', '/servers/{id}', {
		auth: 'session',
		params: ServerId,
		response: Server,
	}),
	ChangeServer: endpoint('PATCH', '/servers/{id}', {
		auth: 'session',
		params: ServerId,
		body: ServerUpdate,
	}),
	DeleteServer: endpoint('DELETE', '/servers/{id}', {
		auth: 'session',
		params: ServerId,
		dangerous: true,
	}),
	ChangePower: endpoint('POST', '/servers/{id}/power', {
		auth: 'session',
		params: ServerId,
		body: PowerChange,
	}),
	InstallLoader: endpoint('POST', '/servers/{id}/reinstall', {
		auth: 'session',
		params: ServerId,
		body: LoaderInstall,
	}),
	InstallModpackFile: endpoint('POST', '/servers/{id}/modpack-file', {
		auth: 'session',
		params: ServerId,
		body: Stream,
	}),
	ShareServer: endpoint('POST', '/servers/{id}/share', {
		auth: 'session',
		params: ServerId,
		body: SharePush,
		response: SharedServer,
		untimed: true,
	}),
	FollowInstance: endpoint('POST', '/servers/{id}/follow', {
		auth: 'session',
		params: ServerId,
		body: InstanceFollow,
		untimed: true,
	}),
	GetStartup: endpoint('GET', '/servers/{id}/startup', {
		auth: 'session',
		params: ServerId,
		response: RuntimeOptions,
	}),
	ChangeStartup: endpoint('PATCH', '/servers/{id}/startup', {
		auth: 'session',
		params: ServerId,
		body: PatchRuntimeOptions,
	}),
	GetProperties: endpoint('GET', '/servers/{id}/properties', {
		auth: 'session',
		params: ServerId,
		response: PropertiesFields,
	}),
	ChangeProperties: endpoint('PATCH', '/servers/{id}/properties', {
		auth: 'session',
		params: ServerId,
		body: PatchPropertiesFields,
		response: PropertiesFields,
	}),
	ListBackups: endpoint('GET', '/servers/{id}/backups', {
		auth: 'session',
		params: ServerId,
		response: BackupsQueue,
	}),
	CreateBackup: endpoint('POST', '/servers/{id}/backups', {
		auth: 'session',
		params: ServerId,
		body: BackupRequest,
		response: PostBackupResponse,
	}),
	ChangeBackupOptions: endpoint('PATCH', '/servers/{id}/backups/options', {
		auth: 'session',
		params: ServerId,
		query: RotationAck,
		body: PatchBackupOptions,
		response: PatchBackupOptionsResponse,
	}),
	DeleteBackups: endpoint('POST', '/servers/{id}/backups/delete', {
		auth: 'session',
		params: ServerId,
		body: DeleteManyBackupRequest,
		dangerous: true,
	}),
	RenameBackup: endpoint('PATCH', '/servers/{id}/backups/{backup_id}', {
		auth: 'session',
		params: BackupRef,
		body: PatchBackup,
	}),
	DeleteBackup: endpoint('DELETE', '/servers/{id}/backups/{backup_id}', {
		auth: 'session',
		params: BackupRef,
		dangerous: true,
	}),
	RestoreBackup: endpoint('POST', '/servers/{id}/backups/{backup_id}/restore', {
		auth: 'session',
		params: BackupRef,
		dangerous: true,
	}),
	RetryBackup: endpoint('POST', '/servers/{id}/backups/{backup_id}/retry', {
		auth: 'session',
		params: BackupRef,
	}),
	AckOperation: endpoint('POST', '/servers/{id}/backups/operations/{operation_id}/ack', {
		auth: 'session',
		params: OperationRef,
	}),
	CancelOperation: endpoint('POST', '/servers/{id}/backups/operations/{operation_id}/cancel', {
		auth: 'session',
		params: OperationRef,
	}),
	GetPerformance: endpoint('GET', '/servers/{id}/performance', {
		auth: 'session',
		params: ServerId,
		response: Performance,
	}),
	SetMemory: endpoint('PUT', '/servers/{id}/memory', {
		auth: 'session',
		params: ServerId,
		body: Memory,
		response: Performance,
	}),
	SetFlags: endpoint('PUT', '/servers/{id}/flags', {
		auth: 'session',
		params: ServerId,
		body: JvmFlags,
		response: Performance,
	}),
	SetRestarts: endpoint('PUT', '/servers/{id}/restarts', {
		auth: 'session',
		params: ServerId,
		body: Restarts,
		response: Performance,
	}),
	SendCommand: endpoint('POST', '/servers/{id}/console', {
		auth: 'session',
		params: ServerId,
		body: ConsoleCommand,
	}),
	SetJava: endpoint('PUT', '/servers/{id}/java', {
		auth: 'session',
		params: ServerId,
		body: JavaPath,
	}),
	GetInsight: endpoint('GET', '/servers/{id}/insight', {
		auth: 'session',
		params: ServerId,
		response: ServerInsight,
	}),
	CheckReachability: endpoint('POST', '/servers/{id}/reachability', {
		auth: 'session',
		params: ServerId,
		body: OpStart,
	}),
	ListOps: endpoint('GET', '/ops', { auth: 'session', response: Schema.Array(Schema.String) }),
	DownloadBackup: endpoint('GET', '/servers/{id}/backups/{backup_id}/download', {
		auth: 'session',
		params: BackupRef,
		response: Stream,
		untimed: true,
	}),
	DownloadWorld: endpoint('GET', '/servers/{id}/download', {
		auth: 'session',
		params: ServerId,
		response: Stream,
		untimed: true,
	}),
	ExportModpack: endpoint('GET', '/servers/{id}/export.mrpack', {
		auth: 'session',
		params: ServerId,
		response: Stream,
		untimed: true,
	}),
}
