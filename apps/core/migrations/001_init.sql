-- Core's schema. Nothing is released, so this one file is edited freely and a local database is
-- reset when it changes; from the first release on, shipped migrations are never edited again.
-- Times are unix seconds. Ids are UUID strings unless noted; servers and backups have 8-character ids.

-- This Core. One row.
CREATE TABLE core (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    -- The audience of every ticket the backend signs for this Core.
    core_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    -- Set at pairing. The only user this Core answers.
    owner_user_id TEXT,
    -- Core's own key for its calls to the backend (`amc_...`), issued at pairing.
    backend_key TEXT,
    -- The backend's ticket keys as it last published them (`api::backend::PublicKeys` JSON), and
    -- when they were fetched. Kept so tickets verify while the backend is down.
    ticket_keys TEXT,
    ticket_keys_at INTEGER,
    -- The release channel the updater follows: 'stable', 'beta', or 'alpha'.
    update_channel TEXT NOT NULL DEFAULT 'stable' CHECK (update_channel IN ('stable', 'beta', 'alpha')),
    -- Install updates as they come out. Off: only when the owner asks.
    auto_update INTEGER NOT NULL DEFAULT 1,
    -- When the owner accepted the Minecraft EULA, once for every server. Null: not yet, and no
    -- server starts.
    eula_accepted_at INTEGER,
    -- Storage this Core offers the shared file pool (`store`). On by default.
    storage_enabled INTEGER NOT NULL DEFAULT 1,
    -- Bytes the store may hold. Null: a tenth of the disk's free space at start, between 10 and
    -- 20 GiB.
    storage_cap INTEGER,
    -- Bytes the store may serve a day. 50 GiB.
    storage_egress_cap INTEGER NOT NULL DEFAULT 53687091200
);

-- The pairing code this Core is showing, shared by every core-cli process on this data folder. One
-- row.
CREATE TABLE pairing (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    code TEXT NOT NULL,
    -- The backend key that works once the code is approved.
    key TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    poll_interval INTEGER NOT NULL
);

-- A server's name, creation time, memory, JVM flags, Java path, content, loader and Minecraft
-- version are its engine instance's, which has the server's id.
CREATE TABLE servers (
    id TEXT PRIMARY KEY,
    -- The managed Java major the owner chose; null means the one the Minecraft version needs.
    java_version INTEGER
);

-- The servers whose files must go: the user deleted them, or making them has not finished. At start
-- Core removes these and no others, since a row can also be missing through a bug.
CREATE TABLE servers_to_remove (
    server_id TEXT PRIMARY KEY
);

-- The App instance a server follows. What version of the instance's share it runs is its engine
-- instance's; this holds the App's names and the newest version pushed until it applies.
CREATE TABLE follows (
    server_id TEXT PRIMARY KEY REFERENCES servers (id) ON DELETE CASCADE,
    -- The App's id and name for the instance.
    instance_id TEXT NOT NULL,
    instance_name TEXT NOT NULL,
    shared_instance_id TEXT NOT NULL,
    -- Null once the newest version pushed applied.
    state TEXT CHECK (state IN ('pending', 'applying', 'failed')),
    error TEXT,
    -- Whether the share's newest version waits for the running server to stop, and whether to
    -- start the server again once it applied.
    pending INTEGER NOT NULL DEFAULT 0,
    start_after INTEGER NOT NULL DEFAULT 0
);

-- The Minecraft accounts of the owner and of those a server is shared with, as the backend last
-- said. Each goes on the whitelist once, so one taken off by hand stays off. `user_id` is whose it
-- is on Amberite, so someone taken off is not back on with another account.
CREATE TABLE shared_players (
    server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
    minecraft_id TEXT NOT NULL,
    -- What a list knows it by where Minecraft does not check who players are.
    name TEXT NOT NULL,
    user_id TEXT NOT NULL,
    -- Sharing put it on the whitelist, and takes it off again. 0 when someone did by hand.
    added INTEGER NOT NULL,
    PRIMARY KEY (server_id, minecraft_id)
);

-- Bans and operators a running game was told of and has not confirmed. Whoever asked heard that it did
-- not happen, so Core takes them back once the game answers again or has ended.
CREATE TABLE unconfirmed (
    server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
    -- The list they may come on.
    file TEXT NOT NULL CHECK (file IN ('banned-players.json', 'ops.json')),
    minecraft_id TEXT NOT NULL,
    -- What the game was told they are called.
    name TEXT NOT NULL,
    PRIMARY KEY (server_id, file, minecraft_id)
);

-- Every time a server ran. copal-run knows in `runs/<server>/minecraft/` whether the last one still
-- does; this is the history.
CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    -- Null while running.
    outcome TEXT CHECK (outcome IN ('stopped', 'crashed', 'killed')),
    -- The last console lines of a crashed run.
    last_lines TEXT,
    -- Whether the server is still to start again after this crash.
    start_again INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX runs_server ON runs (server_id, started_at);

-- Names and avatars as the last ticket for each user carried them, for sessions and the
-- activity log.
CREATE TABLE users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    avatar_url TEXT,
    updated_at INTEGER NOT NULL
);

-- One per device per Core. Only a hash of the token is stored.
CREATE TABLE sessions (
    -- Public id, for listing and revoking. Not the token.
    id TEXT PRIMARY KEY,
    -- SHA-256 of the token.
    token_hash BLOB NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    device_name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    -- Written at most once an hour. A session ends 30 days after this.
    last_used_at INTEGER NOT NULL,
    -- One year after creation, whatever the use.
    expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

-- One-time ids of tickets already used. Kept until the ticket would have expired anyway.
CREATE TABLE used_tickets (
    jti TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
);

-- Every event on this Core: what people did, and what happened by itself. Kept 90 days.
CREATE TABLE activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    -- Who did it, as `ActionUser` names it.
    actor TEXT NOT NULL CHECK (actor IN ('user', 'cli', 'schedule', 'crash_restart', 'core')),
    -- Set when `actor` is 'user'.
    user_id TEXT CHECK ((actor = 'user') = (user_id IS NOT NULL)),
    -- Null for actions on the Core itself. No foreign key: a server's history, including its
    -- deletion, outlives the server.
    server_id TEXT,
    action TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('info', 'warning', 'problem')),
    -- JSON with the details of the action.
    detail TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX activity_at ON activity (at);
CREATE INDEX activity_server ON activity (server_id, at);

-- Calls Core still owes the backend, retried with backoff until it answers.
CREATE TABLE backend_owed (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    -- JSON of `api::backend::OwedCall`.
    call TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL
);

CREATE TABLE backups (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    -- Pre-update backups have their own retention, so they do not evict scheduled ones.
    kind TEXT NOT NULL CHECK (kind IN ('manual', 'scheduled', 'pre_update')),
    state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed')),
    created_at INTEGER NOT NULL
);
CREATE INDEX backups_server ON backups (server_id, created_at);

-- Every create and restore of a backup, queued and run one at a time.
CREATE TABLE backup_operations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    backup_id TEXT NOT NULL REFERENCES backups (id) ON DELETE CASCADE,
    server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('create', 'restore')),
    state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
    -- Who asked. Null for Core itself (schedules, updates) and the local CLI.
    user_id TEXT,
    queued_at INTEGER NOT NULL,
    started_at INTEGER,
    ended_at INTEGER,
    error TEXT,
    -- The App showed the result and was told to stop.
    acked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX backup_operations_state ON backup_operations (state, id);

-- A server's backup schedule, in the App's slot model. Without a row: daily, keeping the last 7.
CREATE TABLE backup_schedules (
    server_id TEXT PRIMARY KEY REFERENCES servers (id) ON DELETE CASCADE,
    -- Always an interval, even with scheduled backups off.
    interval_hours INTEGER NOT NULL,
    -- The automatic slots; 0 turns scheduled backups off.
    keep INTEGER NOT NULL,
    -- When the schedule last came due with nothing new to back up, so the next due time Core
    -- reports is one it keeps.
    skipped_at INTEGER
);

-- When a server restarts by itself. A server without a row has the defaults: crash restart on,
-- nothing scheduled, no smart restarts.
CREATE TABLE restarts (
    server_id TEXT PRIMARY KEY REFERENCES servers (id) ON DELETE CASCADE,
    -- Start the server again after a crash.
    crash INTEGER NOT NULL DEFAULT 1,
    -- JSON of `servers::restarts::Schedule`, null for none.
    schedule TEXT,
    -- Restart once nobody is online and the server has run this many hours. Null: off.
    smart_after_hours INTEGER
);

-- Port mappings Core asked the router for, so a Core that restarts renews them instead of asking
-- again (a PCP router knows a mapping by its nonce). Keyed by server id, or 'core' for the API.
CREATE TABLE port_mappings (
    key TEXT PRIMARY KEY,
    -- JSON of `network::router::Mapping`.
    mapping TEXT NOT NULL
);
