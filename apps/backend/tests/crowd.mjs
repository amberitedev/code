// Other people: accounts with friends, Cores, shares, servers and notifications of their own. Each
// `i` has the same, so everything one account's calls touch stays the size it was however many
// there are.

const HASH = "printf('%064x', i * 7 + v)"
const ROWS = {
	users: [
		'',
		"'crowd' || i, 'crowd' || i, 'crowd' || i, $now",
		'id,username,main_minecraft,created',
	],
	minecraft_accounts: [
		'',
		"'crowd' || i, 'crowd' || i, 'crowd' || i, $now",
		'id,user_id,name,named',
	],
	sessions: [
		'',
		"'crowd' || i, printf('%064x', i), 'crowd' || i, $now, $now, '2099-01-01', '2099-01-01', 'test', '127.0.0.1'",
		'id,token_hash,user_id,created,last_login,expires,refresh_expires,user_agent,ip',
	],
	// Rings, so everyone has the same number of friends whatever the size of the crowd.
	friends: [
		'WHERE i % 10 != 9',
		"'crowd' || i, 'crowd' || (i + 1), i % 2, $now",
		'user_id,friend_id,accepted,created',
	],
	online_accounts: ['', "'crowd' || i", 'user_id'],
	notifications: [
		'JOIN three',
		"'crowd' || i || '-' || v, 'crowd' || i, json_object('type','shared_instance_invite','shared_instance_id','crowd' || i), $now",
		'id,user_id,body,created',
	],
	cores: [
		'',
		"'crowd' || i, 'crowd' || i, 'Core', 'https://192.168.1.2:16662', printf('%064x', i), $now, $now, printf('%064x', i), 'https://203.0.113.' || (i % 250 + 1) || ':16662', '1.0.0'",
		'id,owner_id,name,address,key_hash,created,last_seen,cert_fingerprint,public_address,version',
	],
	core_storage: [
		'',
		"'crowd' || i, 1, 1, 100000000000, 0, 100000000000, 100000000000, 0, $now",
		'core_id,enabled,service,cap,used,free,egress_cap,egress_today,reported',
	],
	shared_instances: [
		'',
		"'crowd' || i, 'crowd' || i, 'Pack', 'crowd' || i, $now",
		'id,owner_id,name,home,created',
	],
	shared_instance_users: [
		'JOIN three',
		"'crowd' || i, 'crowd' || (i - i % 10 + (i + v) % 10), $now, CASE v WHEN 0 THEN 'owner' ELSE 'invite' END",
		'instance_id,user_id,joined_at,join_type',
	],
	shared_instance_versions: [
		'JOIN three',
		`'crowd' || i, v + 1, ${HASH}, 1000, 1000, 1, $now, '1.21.1', 'fabric', 1, 1`,
		'instance_id,version,version_hash,bytes,added,ready,created,game_version,loader,objects,preview',
	],
	core_holdings: [
		'JOIN three',
		`'crowd' || i, ${HASH}, 1000, $now`,
		'core_id,version_hash,bytes,confirmed',
	],
	shared_instance_invites: [
		'',
		"'crowd' || i, 'crowd' || i, '2099-01-01', 0",
		'id,instance_id,expiration,max_uses',
	],
	hosted_servers: [
		'',
		"'crowd' || i, 'server', 'crowd' || i, 'Server', 25565",
		'core_id,server_id,instance_id,name,port',
	],
	hosted_server_players: [
		'WHERE i % 10 != 9',
		"'crowd' || i, 'server', 'crowd' || (i + 1), $now, 'invite'",
		'core_id,server_id,user_id,joined_at,join_type',
	],
	core_auth_codes: [
		'',
		"'crowd' || i, 'crowd' || i, 'Core', 'https://192.168.1.2:16662', printf('%064x', i), '2099-01-01'",
		'code,core_id,name,address,key_hash,expires',
	],
}

/** SQL adding the people numbered `from` up to `to`, a multiple of ten each, one per table. */
export const crowd = (from, to, now) =>
	Object.entries(ROWS).map(
		([table, [source, values, columns]]) =>
			`WITH RECURSIVE people(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM people WHERE i + 1 < ${to}), three(v) AS (VALUES (0),(1),(2)) INSERT INTO ${table} (${columns}) SELECT ${values.replaceAll('$now', `'${now}'`)} FROM people ${source}`,
	)
