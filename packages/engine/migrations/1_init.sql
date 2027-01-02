CREATE TABLE java_versions (
    major_version INTEGER NOT NULL,
    full_version TEXT NOT NULL,
    architecture TEXT NOT NULL,
    path TEXT NOT NULL,

    PRIMARY KEY (major_version)
);

CREATE TABLE modpack_files (
    version_id TEXT NOT NULL,
    files TEXT NOT NULL,
    PRIMARY KEY (version_id)
);

CREATE TABLE instances (
	id TEXT NOT NULL,
	kind TEXT NOT NULL CHECK (kind IN ('client', 'server')),
	path TEXT NOT NULL,
	applied_content_set_id TEXT NULL,

	install_stage TEXT NOT NULL,
	launcher_feature_version TEXT NOT NULL,
	update_channel TEXT NOT NULL DEFAULT 'release',

	name TEXT NOT NULL,
	icon_path TEXT NULL,

	created INTEGER NOT NULL,
	modified INTEGER NOT NULL,
	last_played INTEGER NULL,

	submitted_time_played INTEGER NOT NULL DEFAULT 0,
	recent_time_played INTEGER NOT NULL DEFAULT 0,

	PRIMARY KEY (id),
	UNIQUE (path),
	-- What `instance_servers` refers to, so only a server has a row there.
	UNIQUE (id, kind)
);

CREATE TRIGGER instances_kind_never_changes
BEFORE UPDATE OF kind ON instances
WHEN NEW.kind IS NOT OLD.kind
BEGIN
	SELECT RAISE(ABORT, 'an instance never changes its kind');
END;

-- What only a server has, one row for each.
CREATE TABLE instance_servers (
	instance_id TEXT NOT NULL,
	kind TEXT NOT NULL DEFAULT 'server' CHECK (kind = 'server'),

	port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
	memory_mb INTEGER NOT NULL CHECK (memory_mb > 0),
	-- A JSON array. Null: the flags the host tunes.
	java_args TEXT NULL CHECK (json_type(java_args) = 'array'),
	-- Null: the Java the host manages for the Minecraft version.
	java_path TEXT NULL,
	auto_start TEXT NOT NULL CHECK (auto_start IN ('never', 'on_app_open', 'on_boot')),
	-- Whether the owner has the server open for play. Not who may join, nor whether it runs now.
	access_state TEXT NOT NULL CHECK (access_state IN ('open', 'closed')),
	priority_order INTEGER NOT NULL,
	eula_accepted_at INTEGER NULL,

	PRIMARY KEY (instance_id),
	UNIQUE (port),
	FOREIGN KEY (instance_id, kind) REFERENCES instances(id, kind) ON DELETE CASCADE
);

CREATE TABLE instance_links (
	instance_id TEXT NOT NULL,
	link_kind TEXT NOT NULL,

	-- The player's instance a server is linked to, whatever `link_kind` is. It cannot be deleted
	-- while it has servers.
	parent_instance_id TEXT NULL,

	modrinth_project_id TEXT NULL,
	modrinth_version_id TEXT NULL,

	server_project_id TEXT NULL,

	content_project_id TEXT NULL,
	content_version_id TEXT NULL,

	hosting_server_id TEXT NULL,
	hosting_instance_ids JSONB NULL,
	hosting_active_instance_id TEXT NULL,

	shared_instance_id TEXT NULL,
	imported_name TEXT NULL,
	imported_version_number TEXT NULL,
	imported_filename TEXT NULL,
	shared_instance_role TEXT NULL,
	shared_instance_manager_id TEXT NULL,
	shared_instance_linked_user_id TEXT NULL,
	shared_instance_server_manager_name TEXT NULL,
	shared_instance_server_manager_icon_url TEXT NULL,
	shared_instance_restored_from_remote INTEGER NOT NULL DEFAULT 0,
	shared_instance_pushed_version TEXT NULL,

	PRIMARY KEY (instance_id),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE,
	FOREIGN KEY (parent_instance_id) REFERENCES instances(id) ON DELETE RESTRICT
);

CREATE TRIGGER instance_links_parent_inserted
BEFORE INSERT ON instance_links
WHEN NEW.parent_instance_id IS NOT NULL AND (
	(SELECT kind FROM instances WHERE id = NEW.instance_id) IS NOT 'server'
	OR (SELECT kind FROM instances WHERE id = NEW.parent_instance_id) IS NOT 'client'
)
BEGIN
	SELECT RAISE(ABORT, 'only a server is linked, and only to a player''s instance');
END;

CREATE TRIGGER instance_links_parent_updated
BEFORE UPDATE OF instance_id, parent_instance_id ON instance_links
WHEN NEW.parent_instance_id IS NOT NULL AND (
	(SELECT kind FROM instances WHERE id = NEW.instance_id) IS NOT 'server'
	OR (SELECT kind FROM instances WHERE id = NEW.parent_instance_id) IS NOT 'client'
)
BEGIN
	SELECT RAISE(ABORT, 'only a server is linked, and only to a player''s instance');
END;

CREATE TABLE instance_launch_overrides (
	instance_id TEXT NOT NULL,
	overrides JSONB NOT NULL,

	PRIMARY KEY (instance_id),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
);

CREATE TABLE instance_content_sets (
	id TEXT NOT NULL,
	instance_id TEXT NOT NULL,

	name TEXT NOT NULL,
	source_kind TEXT NOT NULL,
	status TEXT NOT NULL,

	game_version TEXT NOT NULL,
	protocol_version INTEGER NULL,
	loader TEXT NOT NULL,
	loader_version TEXT NULL,

	created INTEGER NOT NULL,
	modified INTEGER NOT NULL,

	PRIMARY KEY (id),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
);

CREATE TABLE instance_content_set_remote_refs (
	content_set_id TEXT NOT NULL,
	ref_type TEXT NOT NULL,
	ref_id TEXT NOT NULL,

	PRIMARY KEY (content_set_id, ref_type),
	FOREIGN KEY (content_set_id)
		REFERENCES instance_content_sets(id)
		ON DELETE CASCADE
);

CREATE TABLE instance_content_set_sync_state (
	content_set_id TEXT NOT NULL,
	provider TEXT NOT NULL,

	applied_update_id TEXT NULL,
	latest_available_update_id TEXT NULL,
	checked_at INTEGER NULL,
	status TEXT NOT NULL,
	applied_backtrack_version TEXT NULL,

	PRIMARY KEY (content_set_id),
	FOREIGN KEY (content_set_id)
		REFERENCES instance_content_sets(id)
		ON DELETE CASCADE
);

CREATE TABLE instance_files (
	id TEXT NOT NULL,
	instance_id TEXT NOT NULL,

	relative_path TEXT NOT NULL,
	file_name TEXT NOT NULL,
	enabled INTEGER NOT NULL,

	sha1 TEXT NOT NULL,
	size INTEGER NOT NULL,
	-- On a server: a client-only file of the pack, never on its disk.
	missing INTEGER NOT NULL DEFAULT 0,

	added_at INTEGER NOT NULL,
	modified_at INTEGER NOT NULL,

	PRIMARY KEY (id),
	UNIQUE (instance_id, relative_path),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
);

-- What a pack or a share last placed in an instance, by the path each file has while it is on. A file
-- on disk with another hash was edited.
CREATE TABLE placed_files (
	instance_id TEXT NOT NULL,
	path TEXT NOT NULL,
	sha1 TEXT NOT NULL,
	source_kind TEXT NOT NULL,
	project_id TEXT NULL,
	-- As it came. Otherwise someone turned it on or off since.
	enabled INTEGER NOT NULL,

	PRIMARY KEY (instance_id, path),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
) WITHOUT ROWID;

-- The instances whose files change now, or changed when the program stopped. The id of the change is
-- stored with its rows: without it, the files go back.
CREATE TABLE file_transactions (
	instance_id TEXT NOT NULL,
	committed_id TEXT NULL,

	PRIMARY KEY (instance_id),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TABLE instance_content_entries (
	id TEXT NOT NULL,
	instance_id TEXT NOT NULL,
	content_set_id TEXT NOT NULL,
	file_id TEXT NULL,

	-- Null only on a server, for a pack file outside a content folder, such as a config.
	project_type TEXT NULL,
	project_id TEXT NULL,
	version_id TEXT NULL,

	source_kind TEXT NOT NULL,
	server_requirement TEXT NOT NULL,
	client_requirement TEXT NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 1,
	-- Someone set the sides by hand.
	sides_unlocked INTEGER NOT NULL DEFAULT 0,
	-- On a server: a client-only file of the pack someone turned on for the server. Pack updates
	-- keep it placed.
	server_override INTEGER NOT NULL DEFAULT 0,

	added_at INTEGER NOT NULL,
	modified_at INTEGER NOT NULL,

	PRIMARY KEY (id),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE,
	FOREIGN KEY (content_set_id)
		REFERENCES instance_content_sets(id)
		ON DELETE CASCADE,
	FOREIGN KEY (file_id) REFERENCES instance_files(id) ON DELETE SET NULL
);

CREATE TABLE instance_content_update_checks (
	content_entry_id TEXT NOT NULL,

	update_channel TEXT NOT NULL,
	update_version_id TEXT NULL,
	checked_at INTEGER NOT NULL,

	PRIMARY KEY (content_entry_id),
	FOREIGN KEY (content_entry_id)
		REFERENCES instance_content_entries(id)
		ON DELETE CASCADE
);

CREATE TABLE running_games (
	instance_id TEXT NOT NULL,
	started_at INTEGER NOT NULL,
	counted_until INTEGER NOT NULL,
	launched INTEGER NOT NULL,
	xml_logging INTEGER NOT NULL,
	can_ask INTEGER NOT NULL,
	post_exit_command TEXT NULL,
	post_exit_env TEXT NOT NULL,

	PRIMARY KEY (instance_id),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
);

CREATE TABLE attached_world_data (
	instance_id TEXT NOT NULL,
	world_type TEXT CHECK ( world_type in ('singleplayer', 'server') ) NOT NULL,
	world_id TEXT NOT NULL,
	display_status TEXT NOT NULL DEFAULT 'normal',
	project_id TEXT NULL,
	content_kind TEXT NULL,

	PRIMARY KEY (instance_id, world_type, world_id),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
);

CREATE TABLE engine_metadata (
	key TEXT NOT NULL,
	value TEXT NOT NULL,
	updated_at INTEGER NOT NULL DEFAULT (unixepoch()),

	PRIMARY KEY (key)
);

CREATE TABLE instance_quarantines (
	instance_id TEXT PRIMARY KEY NOT NULL,
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
);

CREATE TABLE instance_icon_configs (
	instance_id TEXT NOT NULL,
	background TEXT NOT NULL,
	symbol TEXT NOT NULL,

	PRIMARY KEY (instance_id),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
);

CREATE TABLE instance_content_locks (
	file_id TEXT NOT NULL,

	PRIMARY KEY (file_id),
	FOREIGN KEY (file_id) REFERENCES instance_files(id) ON DELETE CASCADE
);

CREATE TABLE instance_content_groups (
	id TEXT NOT NULL,
	instance_id TEXT NOT NULL,
	content_type TEXT NOT NULL,
	name TEXT NOT NULL,
	display_order INTEGER NOT NULL DEFAULT 0,

	PRIMARY KEY (id),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE,
	CHECK (length(trim(name)) > 0)
);

CREATE TABLE instance_content_group_memberships (
	instance_id TEXT NOT NULL,
	content_type TEXT NOT NULL,
	item_key TEXT NOT NULL,
	group_id TEXT NOT NULL,

	PRIMARY KEY (instance_id, content_type, item_key),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE,
	FOREIGN KEY (group_id) REFERENCES instance_content_groups(id) ON DELETE CASCADE
);

CREATE TABLE store_instance_files (
	file_id TEXT PRIMARY KEY NOT NULL REFERENCES instance_files(id) ON DELETE CASCADE,
	blob_sha512 TEXT NOT NULL,
	materialization_kind TEXT NOT NULL CHECK (materialization_kind IN ('reflink', 'hardlink', 'copy'))
);

CREATE TABLE store_retained_refs (
	owner_kind TEXT NOT NULL,
	owner_id TEXT NOT NULL,
	blob_sha512 TEXT NOT NULL,
	PRIMARY KEY (owner_kind, owner_id, blob_sha512)
);

CREATE TABLE store_operations (
	id TEXT PRIMARY KEY NOT NULL,
	instance_id TEXT NOT NULL,
	payload TEXT NOT NULL,
	created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE shared_instance_applied_files (
	instance_id TEXT NOT NULL,
	version INTEGER NOT NULL,
	files TEXT NOT NULL,
	-- What the version leaves out of its modpack.
	removed_files TEXT NOT NULL DEFAULT '[]',

	PRIMARY KEY (instance_id),
	FOREIGN KEY (instance_id) REFERENCES instances(id) ON DELETE CASCADE
);

CREATE INDEX instances_path ON instances(path);

CREATE INDEX instance_links_parent_instance_id
	ON instance_links(parent_instance_id);

CREATE INDEX instances_applied_content_set_id
	ON instances(applied_content_set_id);

CREATE INDEX instance_links_link_kind ON instance_links(link_kind);

CREATE INDEX instance_links_modrinth_project_id
	ON instance_links(modrinth_project_id);

CREATE INDEX instance_links_server_project_id
	ON instance_links(server_project_id);

CREATE INDEX instance_links_hosting_server_id
	ON instance_links(hosting_server_id);

CREATE INDEX instance_links_hosting_active_instance_id
	ON instance_links(hosting_active_instance_id);

CREATE INDEX instance_links_shared_instance_id
	ON instance_links(shared_instance_id);

CREATE INDEX instance_content_sets_instance_id
	ON instance_content_sets(instance_id);

CREATE INDEX instance_content_set_remote_refs_ref
	ON instance_content_set_remote_refs(ref_type, ref_id);

CREATE INDEX instance_content_set_sync_state_provider
	ON instance_content_set_sync_state(provider);

CREATE INDEX instance_content_set_sync_state_latest_available_update_id
	ON instance_content_set_sync_state(latest_available_update_id);

CREATE INDEX instance_files_instance_id ON instance_files(instance_id);

CREATE INDEX instance_files_sha1 ON instance_files(sha1);

CREATE INDEX instance_files_missing ON instance_files(missing);

CREATE INDEX instance_content_entries_instance_id
	ON instance_content_entries(instance_id);

CREATE INDEX instance_content_entries_content_set_id
	ON instance_content_entries(content_set_id);

CREATE INDEX instance_content_entries_file_id
	ON instance_content_entries(file_id);

CREATE INDEX instance_content_entries_project_id
	ON instance_content_entries(project_id);

CREATE INDEX instance_content_entries_version_id
	ON instance_content_entries(version_id);

CREATE INDEX instance_content_entries_source_kind
	ON instance_content_entries(source_kind);

CREATE INDEX instance_content_update_checks_update_version_id
	ON instance_content_update_checks(update_version_id);

CREATE INDEX attached_world_data_instance_id
	ON attached_world_data(instance_id);

CREATE UNIQUE INDEX instance_content_entries_content_set_file_unique
	ON instance_content_entries(content_set_id, file_id)
	WHERE file_id IS NOT NULL;

CREATE UNIQUE INDEX instance_content_entries_content_set_project_version_unique
	ON instance_content_entries(content_set_id, project_id, version_id)
	WHERE file_id IS NULL
		AND project_id IS NOT NULL
		AND version_id IS NOT NULL;

CREATE INDEX instance_content_groups_instance_type_order
	ON instance_content_groups(instance_id, content_type, display_order);

CREATE INDEX instance_content_group_memberships_group_id
	ON instance_content_group_memberships(group_id);

CREATE INDEX store_instance_files_blob ON store_instance_files(blob_sha512);

CREATE INDEX store_operations_instance ON store_operations(instance_id);

INSERT INTO engine_metadata (key, value, updated_at)
VALUES ('store_cache_limit_bytes', '5368709120', unixepoch());
