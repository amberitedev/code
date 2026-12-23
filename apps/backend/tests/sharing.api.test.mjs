import * as NodeAssert from 'node:assert/strict'
import * as NodeCrypto from 'node:crypto'
import * as NodeTest from 'node:test'

import { client, startBackend } from './worker.mjs'

const { PUSH_BATCH_FILES } = client

// Every call here is one the App makes from `packages/engine/src/api/instance/shared` or a Core
// makes from `apps/core/src/storage.rs`, and every answer is checked for the fields that code
// reads. Files never reach the backend: the App sends a manifest of encrypted objects and the
// Core reports which versions it holds.

const GB = 1024 ** 3
const EMPTY_ROOT = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync('ed25519')
const kid = 'test-key'
const JOINED_AT = '2026-01-01T00:00:00.000Z'
const TICKET_KEY = JSON.stringify({ ...privateKey.export({ format: 'jwk' }), kid })
const sha256 = (bytes) => NodeCrypto.createHash('sha256').update(bytes).digest('hex')
const content = {
	modrinthIds: ['AABBCCDD'],
	modpackId: null,
	removedFiles: [],
	gameVersion: '1.21.1',
	loader: 'fabric',
	loaderVersion: '0.16.9',
}

/** The claims of a ticket, and whether the backend's key signed it. */
function decode(ticket) {
	const [header, claims, signature] = ticket.split('.')
	const json = (part) => JSON.parse(Buffer.from(part, 'base64url').toString())
	return {
		claims: json(claims),
		valid: NodeCrypto.verify(
			null,
			Buffer.from(`${header}.${claims}`),
			publicKey,
			Buffer.from(signature, 'base64url'),
		),
	}
}

/** A file as the App's push describes it, with `size` plain bytes behind a random object name. */
function file(fileName, fileType, size, key = fileType === 'config') {
	const object = sha256(NodeCrypto.randomBytes(32))
	return {
		fileName,
		fileType,
		fileSize: size,
		sha1: NodeCrypto.createHash('sha1').update(NodeCrypto.randomBytes(16)).digest('hex'),
		sha256: sha256(NodeCrypto.randomBytes(16)),
		object,
		objectSize: size + 16 * Math.max(1, Math.ceil(size / 1_048_576)),
		...(key ? { key: NodeCrypto.randomBytes(32).toString('hex') } : {}),
	}
}

/** Files in the order a push sends them. */
const sorted = (files) => files.toSorted((a, b) => (a.object < b.object ? -1 : 1))

/** A version's hash: the hash of its distinct object hashes, sorted, as raw bytes. */
function root(files) {
	const objects = [...new Set(files.map((entry) => entry.object))].sort()
	return sha256(Buffer.concat(objects.map((object) => Buffer.from(object, 'hex'))))
}

/** A PNG as far as its bytes tell. */
const png = () =>
	Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), NodeCrypto.randomBytes(56)])

const bytes = (files) => {
	const seen = new Map(files.map((entry) => [entry.object, entry.objectSize]))
	return [...seen.values()].reduce((sum, size) => sum + size, 0)
}

/** Rejects with the contract error `_tag`. */
const refused = (promise, _tag, message) => NodeAssert.rejects(promise, { _tag }, message)

/**
 * Rejects as invalid: by the backend, or by the contract's schema before the client sends it,
 * which the backend's own decoding would refuse the same way.
 */
const invalid = (promise, message) =>
	NodeAssert.rejects(
		promise,
		(error) => error._tag === 'InvalidInput' || error.message === 'Schema validation failed',
		message,
	)

NodeTest.test('sharing API as the App and Cores use it, with files in the pool', async () => {
	const backend = await startBackend('sharing-contract', { TICKET_KEY })
	try {
		const { db, files } = backend
		for (const user of ['owner', 'friend', 'stranger', 'other']) await backend.account(user)
		await db
			.prepare('INSERT INTO friends (user_id,friend_id,accepted,created) VALUES (?,?,1,?)')
			.bind('owner', 'friend', JOINED_AT)
			.run()
		// The owner's own Core, and a second Core owned by someone else. Neither has reported
		// its storage yet, so neither can take a share. Without a server, a share lives on
		// other people's Cores when one can take it.
		for (const [id, owner, key] of [
			['core', 'owner', 'amc_core'],
			['core2', 'other', 'amc_core2'],
		])
			await db
				.prepare(
					'INSERT INTO cores (id,owner_id,name,address,cert_fingerprint,key_hash,created,last_seen) VALUES (?,?,?,?,?,?,?,?)',
				)
				.bind(
					id,
					owner,
					id,
					`https://192.168.1.${id === 'core' ? 2 : 3}:16662`,
					'f'.repeat(64),
					NodeCrypto.createHash('sha256').update(key).digest('hex'),
					'2026-01-01',
					'2026-01-01',
				)
				.run()
		/** Makes the call `tag` as `user`, a session or a Core key. */
		const call = (tag, payload, user = 'mra_owner') => backend.call(tag, payload, { token: user })
		/** `user`'s friends socket, and a wait for it to be told a share's `list` changed. */
		const listen = async (user) => {
			const connection = await backend.fetch(
				`http://local.test/_internal/launcher_socket?code=mra_${user}`,
				{ headers: { upgrade: 'websocket' } },
			)
			const live = connection.webSocket
			live.accept()
			const events = []
			live.addEventListener('message', (event) => events.push(JSON.parse(event.data)))
			const told = (share, list = 'users') =>
				new Promise((resolve) => {
					const check = () => {
						if (
							events.some(
								(event) =>
									event._tag === 'SharedInstanceChanged' &&
									event.sharedInstanceId === share &&
									event.list === list,
							)
						) {
							live.removeEventListener('message', check)
							resolve()
						}
					}
					live.addEventListener('message', check)
					check()
				})
			return { live, events, told }
		}
		/** A push without files. */
		const newVersion = (overrides = {}) => ({
			content: { ...content, ...overrides },
			versionHash: EMPTY_ROOT,
			batches: 0,
		})
		/** Sends a push's files, already encrypted and named, in batches, and answers how many. */
		const sendFiles = async (id, external, user) => {
			const files = sorted(external)
			const versionHash = root(external)
			let batch = 0
			for (; batch * PUSH_BATCH_FILES < files.length; batch++)
				await call(
					'AddVersionFiles',
					{
						id,
						versionHash,
						batch,
						files: files.slice(batch * PUSH_BATCH_FILES, (batch + 1) * PUSH_BATCH_FILES),
					},
					user,
				)
			return { versionHash, batches: batch }
		}
		/** `create_version`: the files in batches, then the version of them. */
		const push = async (id, external, { user = 'mra_owner', ...options } = {}) => {
			const sent = await sendFiles(id, external, user)
			return call('CreateVersion', { id, ...newVersion(), ...sent, ...options }, user)
		}
		/** What R2 keeps of each of `versions`: its manifest and its object list. */
		const stored = (id, versions) =>
			versions.flatMap((version) => [
				`manifests/${id}/${version}`,
				`manifests/${id}/${version}.objects`,
			])
		/** A Core's storage report, as `copal` sends it after an upload and once an hour. */
		const report = (core, versions, extra = {}) =>
			call(
				'ReportStorage',
				{
					enabled: true,
					service: false,
					cap: 20 * GB,
					used: versions.reduce((sum, entry) => sum + entry.bytes, 0),
					free: 100 * GB,
					egressCap: 50 * GB,
					egressToday: 0,
					versions: versions.map((entry) => ({ root: entry.root, bytes: entry.bytes })),
					...extra,
				},
				`amc_${core}`,
			)
		const latestVersion = (id, user) => call('GetLatestVersion', { id }, user)
		const manifests = async (id) =>
			(await files.list({ prefix: `manifests/${id}/` })).objects.map((object) => object.key).sort()
		const notifications = async () =>
			(await db.prepare('SELECT COUNT(*) AS count FROM notifications').first()).count
		/** The user's unread invites to the share, which the App shows again at every sign-in. */
		const unread = async (user, id) =>
			(
				await db
					.prepare(
						"SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND read = 0 AND json_extract(body,'$.shared_instance_id') = ?",
					)
					.bind(user, id)
					.first()
			).count

		// Share an instance: create it, name it, give it an icon, invite a friend.
		const { id } = await call('CreateSharedInstance', { name: 'Proof' })
		await call('UpdateSharedInstance', { id, name: 'Proof pack' })
		// An icon is served as the image its bytes are.
		const putIcon = (image) => call('SetIcon', { id, image })
		await refused(putIcon(new TextEncoder().encode('<script>alert(1)</script>')), 'InvalidInput')
		const icon = png()
		await putIcon(icon)
		const info = await call('GetSharedInstance', { id })
		NodeAssert.equal(info.name, 'Proof pack')
		const image = await backend.fetch(info.icon)
		NodeAssert.equal(image.headers.get('content-type'), 'image/png')
		NodeAssert.equal(image.headers.get('x-content-type-options'), 'nosniff')
		NodeAssert.deepEqual(Buffer.from(await image.arrayBuffer()), icon)
		NodeAssert.equal(info.installedOnce, false)
		NodeAssert.equal(info.linkedServer, null)
		NodeAssert.equal(info.iconConfig, null, 'an uploaded image has no icon editor settings')
		// An icon made in the icon editor is only its settings, and replaces the uploaded image.
		const iconConfig = { background: { type: 'color', value: '#c78aff' }, symbol: 'dusk_block' }
		const generated = (config) => call('SetGeneratedIcon', { id, icon: config })
		await invalid(generated({ ...iconConfig, symbol: 'Not A Symbol' }))
		await generated(iconConfig)
		const drawn = await call('GetSharedInstance', { id })
		NodeAssert.deepEqual([drawn.icon, drawn.iconConfig], [null, iconConfig])
		NodeAssert.equal((await backend.fetch(info.icon)).status, 404, 'the replaced image is gone')
		NodeAssert.equal((await files.list({ prefix: `icons/${id}/` })).objects.length, 0)
		// Inviting a batch invites those who accept invitations and names the rest.
		NodeAssert.deepEqual(
			await call('InviteInstanceUsers', { id, userIds: ['friend', 'stranger'] }),
			{
				failed: ['stranger'],
			},
		)
		NodeAssert.equal(await notifications(), 0, 'no invitation before there is something to install')

		// An invite link previews the share without signing in; there is no version to show yet.
		const link = await call('CreateInvite', { id })
		const preview = (version = true) =>
			backend.call('GetInvite', { id: link.id, ...(version ? { version } : {}) })
		const empty = await preview()
		NodeAssert.deepEqual(empty.inviter, { id: 'owner', name: 'owner', avatar: null })
		NodeAssert.equal(empty.version, undefined)

		// A version with only Modrinth content needs no Core and is ready at once.
		// A push is answered with the version alone, not the manifest it sent.
		NodeAssert.deepEqual(await push(id, []), { version: 1, ready: true })
		const first = await call('GetVersion', { id, version: 1 })
		NodeAssert.equal(first.manifest.versionHash, EMPTY_ROOT)
		NodeAssert.deepEqual(first.manifest.externalFiles, [])
		NodeAssert.deepEqual(first.reports, { content: 0 })
		NodeAssert.equal(await notifications(), 1, 'the friend is invited once a version is ready')
		const invite = await db
			.prepare(
				"SELECT json_extract(n.body,'$.invited_by_username') AS inviter, u.username AS owner FROM notifications n JOIN users u ON u.id = json_extract(n.body,'$.invited_by')",
			)
			.first()
		NodeAssert.ok(invite.owner)
		NodeAssert.equal(invite.inviter, invite.owner, 'the invite names who sent it')

		// A version with files needs a Core. None has reported storage yet.
		const jar = file('private-mod.jar', 'mod', 300_000)
		const config = file('config/private-mod/client.toml', 'config', 20)
		await refused(push(id, [jar, config]), 'NoStorage')
		NodeAssert.deepEqual(await report('core2', []), { drop: [], pull: [] })

		// The push: the backend keeps the manifest, picks another person's Core, and hands out a
		// store ticket. Nothing is ready until the Core confirms.
		const second = await push(id, [jar, config])
		const secondRoot = root([jar, config])
		NodeAssert.equal(second.version, 2)
		NodeAssert.equal(second.ready, false)
		NodeAssert.equal(second.upload.core.id, 'core2')
		NodeAssert.equal(second.upload.core.certFingerprint, 'f'.repeat(64))
		const store = decode(second.upload.ticket)
		NodeAssert.ok(store.valid)
		NodeAssert.equal(Date.parse(second.upload.expires), store.claims.exp * 1000)
		NodeAssert.equal(store.claims.kind, 'store')
		NodeAssert.equal(store.claims.aud, 'core2')
		NodeAssert.equal(store.claims.root, secondRoot)
		NodeAssert.equal(store.claims.bytes, bytes([jar, config]))
		NodeAssert.ok(store.claims.iat > 0)
		NodeAssert.equal(store.claims.exp - store.claims.iat, 3600)
		NodeAssert.deepEqual(
			(await call('GetVersion', { id, version: 2 })).manifest.externalFiles,
			sorted([jar, config]),
		)
		NodeAssert.deepEqual(await manifests(id), stored(id, [1, 2]))
		NodeAssert.deepEqual(
			{
				...(await db
					.prepare('SELECT home, replica FROM shared_instances WHERE id = ?')
					.bind(id)
					.first()),
			},
			{ home: 'core2', replica: null },
			'no second Core offers storage, so there is no replica yet',
		)
		NodeAssert.equal(await unread('friend', id), 1)
		NodeAssert.equal(
			(await latestVersion(id, 'mra_friend')).version,
			1,
			'the App previews what an invite installs before it is accepted',
		)
		await call('AcceptPendingInvite', { id }, 'mra_friend')
		NodeAssert.equal(await unread('friend', id), 0, 'joining answers the invitation')
		// The Library's Install cards: each share a member can install, as of its latest ready version.
		const listed = async (user = 'mra_owner') =>
			(await call('ListSharedInstances', undefined, user)).find((share) => share.id === id)
		const card = {
			id,
			name: 'Proof pack',
			icon: null,
			iconConfig,
			ownerId: 'owner',
			version: 1,
			gameVersion: content.gameVersion,
			loader: content.loader,
		}
		NodeAssert.deepEqual(await listed('mra_friend'), card)
		NodeAssert.deepEqual(await listed(), card)
		NodeAssert.equal(await listed('mra_stranger'), undefined)
		NodeAssert.equal(
			(await latestVersion(id, 'mra_friend')).version,
			1,
			'members get the latest ready version',
		)
		await refused(
			call('GetVersion', { id, version: 2 }, 'mra_friend'),
			'NotFound',
			'members do not see a version before it is ready',
		)
		NodeAssert.equal((await call('GetSharedInstance', { id }, 'mra_friend')).installedOnce, true)

		// Pushing the same files again resumes the upload; other files wait for it.
		const resumed = await push(id, [jar, config])
		NodeAssert.equal(resumed.version, 2)
		NodeAssert.notEqual(resumed.upload.ticket, second.upload.ticket)
		await refused(push(id, [jar]), 'PushInFlight')

		// The Core confirms: the version is ready, and members get holders and a fetch ticket.
		const held = [{ root: secondRoot, bytes: bytes([jar, config]) }]
		NodeAssert.deepEqual(await report('core2', held), { drop: [], pull: [] })
		const latest = await latestVersion(id, 'mra_friend')
		NodeAssert.equal(latest.version, 2)
		NodeAssert.equal(latest.ready, true)
		NodeAssert.deepEqual(latest.manifest.content, content)
		NodeAssert.equal(latest.manifest.versionHash, secondRoot)
		NodeAssert.deepEqual(
			latest.download.holders.map((core) => core.id),
			['core2'],
		)
		const fetched = decode(latest.download.ticket)
		NodeAssert.ok(fetched.valid)
		NodeAssert.equal(fetched.claims.kind, 'fetch')
		NodeAssert.deepEqual(fetched.claims.aud, ['core2'])
		NodeAssert.equal(fetched.claims.root, secondRoot)
		NodeAssert.equal(fetched.claims.exp - fetched.claims.iat, 6 * 3600)
		const kept = latest.manifest.externalFiles
		NodeAssert.equal(kept.find((entry) => entry.fileType === 'config').key, config.key)
		NodeAssert.equal(kept.find((entry) => entry.fileType === 'mod').key, undefined)
		await refused(latestVersion(id, 'mra_stranger'), 'NotMember')

		// The preview shows the ready version, but never file keys or pool access.
		const shown = (await preview()).version
		NodeAssert.equal(shown.version, 2)
		NodeAssert.equal(shown.ready, true)
		NodeAssert.deepEqual(
			shown.manifest.externalFiles.map((entry) => entry.fileName),
			sorted([jar, config]).map((entry) => entry.fileName),
		)
		NodeAssert.ok(shown.manifest.externalFiles.every((entry) => entry.key === undefined))
		NodeAssert.equal(shown.download, undefined)
		NodeAssert.equal(shown.upload, undefined)
		NodeAssert.doesNotMatch(JSON.stringify(shown), /ticket/)
		NodeAssert.equal((await preview(false)).version, undefined)

		// A member reports broken files; the owner sees it and nobody else.
		const reportVersion = (kind) =>
			call('ReportVersion', { id, version: 2, coreId: 'core', kind }, 'mra_friend')
		await reportVersion('content')
		await reportVersion('content')
		NodeAssert.deepEqual((await call('GetVersion', { id, version: 2 })).reports, { content: 1 })
		await invalid(reportVersion('odd'))

		// What a manifest may not say.
		const { key: _key, ...keyless } = config
		const { sha1: _sha1, ...unhashed } = jar
		for (const external of [
			[{ ...jar, key: NodeCrypto.randomBytes(32).toString('hex') }],
			[keyless],
			[{ ...jar, objectSize: jar.objectSize + 1 }],
			[unhashed],
			[{ ...jar, fileName: '../escape.jar' }],
			[jar, jar],
		])
			await invalid(push(id, external), JSON.stringify(external[0]))
		// Past 4096 files, a push has more batches than the contract takes.
		await invalid(
			push(
				id,
				Array.from({ length: 4097 }, (_, index) => file(`${index}.jar`, 'mod', 1)),
			),
		)
		const mismatched = { id, versionHash: root([config]), batches: 1 }
		await call('AddVersionFiles', { ...mismatched, batch: 0, files: [jar] })
		await refused(
			call('CreateVersion', { ...newVersion(), ...mismatched }),
			'InvalidInput',
			'the root must match the files',
		)
		await refused(
			call('AddVersionFiles', { ...mismatched, batch: 0, files: sorted([jar, config]).reverse() }),
			'InvalidInput',
			'files come sorted by object',
		)

		// A large push's batches each add to the last, so one with a batch missing is refused, and
		// the version clears them. A batch sent again replaces itself.
		const big = await call('CreateSharedInstance', { name: 'Big' })
		const many = Array.from({ length: PUSH_BATCH_FILES + 1 }, (_, index) =>
			file(`${index}.jar`, 'mod', 1),
		)
		const last = {
			id: big.id,
			versionHash: root(many),
			batch: 1,
			files: sorted(many).slice(PUSH_BATCH_FILES),
		}
		await refused(call('AddVersionFiles', last), 'InvalidInput')
		await sendFiles(big.id, many)
		await call('AddVersionFiles', last)
		const bigVersion = await call('CreateVersion', {
			id: big.id,
			...newVersion(),
			versionHash: root(many),
			batches: 2,
		})
		const bigManifest = (await call('GetVersion', { id: big.id, version: bigVersion.version }))
			.manifest
		NodeAssert.deepEqual(bigManifest.externalFiles, sorted(many))
		NodeAssert.deepEqual(await manifests(big.id), stored(big.id, [bigVersion.version]))
		await call('DeleteSharedInstance', { id: big.id })
		await refused(push(id, [file('huge.jar', 'mod', GB)]), 'LimitReached')

		// An unchanged file keeps its object. Five versions are kept by default, files included:
		// the sixth ready version prunes the first manifest, and the Core is told to drop the
		// roots of versions no longer kept.
		const pushed = [secondRoot]
		for (let push_ = 0; push_ < 5; push_++) {
			const changed = file(config.fileName, 'config', 30 + push_)
			const version = await push(id, [jar, changed])
			NodeAssert.equal(version.ready, false)
			pushed.push(root([jar, changed]))
			const answer = await report(
				'core2',
				pushed.map((root) => ({ root, bytes: 1 })),
			)
			NodeAssert.deepEqual(answer.pull, [])
			NodeAssert.deepEqual(
				[...answer.drop].sort(),
				pushed.slice(0, Math.max(0, pushed.length - 5)).sort(),
				'the files of kept versions stay',
			)
		}
		const current = await latestVersion(id)
		NodeAssert.equal(current.version, 7)
		NodeAssert.equal(current.ready, true)
		await refused(call('GetVersion', { id, version: 1 }), 'NotFound')
		await refused(call('GetVersion', { id, version: 2 }), 'NotFound')
		NodeAssert.equal((await call('GetVersion', { id, version: 3 })).version, 3)
		NodeAssert.deepEqual(await manifests(id), stored(id, [3, 4, 5, 6, 7]))

		// A home that already holds the exact objects makes a version ready at once.
		const currentRoot = current.manifest.versionHash
		const again = await report('core2', [{ root: currentRoot, bytes: 1 }])
		NodeAssert.deepEqual(again.drop, [])
		const same = await push(id, current.manifest.externalFiles)
		NodeAssert.equal(same.version, 8)
		NodeAssert.equal(same.ready, true)

		// A replica is told to pull the kept versions it lacks from the home. Versions 7 and 8
		// have the same files, so that is one root.
		await db.prepare('UPDATE shared_instances SET replica = ? WHERE id = ?').bind('core', id).run()
		const replica = await report('core', [])
		NodeAssert.equal(replica.pull.length, 1)
		NodeAssert.equal(replica.pull[0].root, currentRoot)
		const pull = decode(replica.pull[0].ticket)
		NodeAssert.ok(pull.valid)
		NodeAssert.equal(pull.claims.kind, 'pull')
		NodeAssert.equal(pull.claims.aud, 'core')
		NodeAssert.equal(pull.claims.source.core.id, 'core2')
		NodeAssert.equal(pull.claims.source.core.certFingerprint, 'f'.repeat(64))
		const inner = decode(pull.claims.source.ticket)
		NodeAssert.equal(inner.claims.kind, 'fetch')
		NodeAssert.deepEqual(inner.claims.aud, ['core2'])
		await report('core', [{ root: currentRoot, bytes: 1 }])
		const both = await latestVersion(id, 'mra_friend')
		NodeAssert.deepEqual(
			both.download.holders.map((core) => core.id),
			['core2', 'core'],
		)
		NodeAssert.deepEqual(decode(both.download.ticket).claims.aud, ['core2', 'core'])

		// The friends socket tells an App when its account loses a share, so an open page notices.
		const { live, events, told } = await listen('friend')

		// Leaving and removal revoke access to versions.
		await call('RemoveInstanceUsers', { id, userIds: ['friend'] })
		await told(id)
		await refused(latestVersion(id, 'mra_friend'), 'NotMember')
		NodeAssert.equal(
			(await call('GetSharedInstance', { id })).installedOnce,
			true,
			'a share stays installed once after its last friend leaves',
		)

		// A quarantined share's invite preview shows no version.
		await db.prepare('UPDATE shared_instances SET quarantine = 1 WHERE id = ?').bind(id).run()
		NodeAssert.equal((await preview()).version, undefined)
		NodeAssert.equal(await listed(), undefined, 'a quarantined share cannot be installed')

		// Deleting a share removes its manifests.
		await call('DeleteSharedInstance', { id })
		NodeAssert.deepEqual(await manifests(id), [])

		// Its members are told when a share they joined is deleted.
		const gone = await call('CreateSharedInstance', { name: 'Gone' })
		await push(gone.id, [])
		await call('InviteInstanceUsers', { id: gone.id, userIds: ['friend'] })
		await call('AcceptPendingInvite', { id: gone.id }, 'mra_friend')
		await call('DeleteSharedInstance', { id: gone.id })
		await told(gone.id)

		// A 3 GB allowance on other people's Cores, across every share's kept versions.
		// Each exactly 1 GiB once encrypted: 1,024 chunks of 16 tag bytes each.
		const shares = []
		for (const name of ['A', 'B', 'C']) {
			const share = await call('CreateSharedInstance', { name })
			const big = file(`${name}.jar`, 'mod', GB - 16 * 1024)
			await push(share.id, [big])
			shares.push({ id: share.id, root: root([big]), big })
		}
		// Versions still uploading count too, so pushes to several shares at once cannot pass.
		const full = await call('CreateSharedInstance', { name: 'Full' })
		await refused(push(full.id, [file('one.jar', 'mod', 1)]), 'LimitReached')
		await report(
			'core2',
			shares.map((share) => ({ root: share.root, bytes: GB })),
		)
		await refused(push(full.id, [file('one.jar', 'mod', 1)]), 'LimitReached')
		// Replacing a share's own version is fine.
		await push(shares[0].id, [shares[0].big])

		// Deleting a share removes its manifests; the Core drops its files at its next report.
		await call('DeleteSharedInstance', { id: shares[2].id })
		await refused(call('GetSharedInstance', { id: shares[2].id }), 'NotFound')
		NodeAssert.deepEqual(await manifests(shares[2].id), [])
		const after = await report(
			'core2',
			shares.map((share) => ({ root: share.root, bytes: 1 })),
		)
		NodeAssert.ok(after.drop.includes(shares[2].root))
		NodeAssert.ok(!after.drop.includes(shares[0].root))

		// A new file in B's next version adds to usage; the same file again in A's did not. Over
		// the allowance, deleting an old version frees the space.
		const usage = () => call('GetShareStorage', undefined)
		NodeAssert.equal((await usage()).used, 2 * GB)
		const bigger = file('B2.jar', 'mod', GB - 16 * 1024)
		await push(shares[1].id, [bigger])
		await report(
			'core2',
			[shares[0].root, shares[1].root, root([bigger])].map((root) => ({
				root,
				bytes: GB,
			})),
		)
		const overview = await usage()
		NodeAssert.equal(overview.used, 3 * GB)
		NodeAssert.equal(overview.allowance, 3 * GB)
		const b = overview.shares.find((share) => share.id === shares[1].id)
		NodeAssert.equal(b.counted, true)
		NodeAssert.deepEqual(
			b.versions.map(({ version, ready, current }) => ({ version, ready, current })),
			[
				{ version: 2, ready: true, current: true },
				{ version: 1, ready: true, current: false },
			],
		)
		await NodeAssert.rejects(push(full.id, [file('one.jar', 'mod', 1)]), {
			_tag: 'LimitReached',
			message: /Delete old versions to free space/,
		})
		await refused(call('DeleteVersion', { id: shares[1].id, version: 2 }), 'Conflict')
		await refused(
			call('DeleteVersion', { id: shares[1].id, version: 1 }, 'mra_friend'),
			'Forbidden',
		)
		await call('DeleteVersion', { id: shares[1].id, version: 1 })
		NodeAssert.equal((await usage()).used, 2 * GB)
		NodeAssert.deepEqual(await manifests(shares[1].id), stored(shares[1].id, [2]))

		// An instance with a server on the owner's Core is homed there, its replica on a Core
		// friends can reach.
		const served = await call('CreateSharedInstance', { name: 'Served' })
		await call('InviteInstanceUsers', { id: served.id, userIds: ['friend'] })
		const world = file('world.jar', 'mod', 1000)
		const servedVersion = await push(served.id, [world], { serverCore: 'core' })
		NodeAssert.equal(servedVersion.upload.core.id, 'core')
		const placed = async () => ({
			...(await db
				.prepare('SELECT home, replica FROM shared_instances WHERE id = ?')
				.bind(served.id)
				.first()),
		})
		NodeAssert.deepEqual(await placed(), { home: 'core', replica: 'core2' })

		// A Core whose owner turns storage off runs privately: other people's shares move off it.
		await report('core2', [], { enabled: false })
		NodeAssert.deepEqual(await placed(), { home: 'core', replica: null })

		// With no one else's Core offering storage, the owner's own takes a share without a server.
		const fallback = await call('CreateSharedInstance', { name: 'Fallback' })
		const fallbackVersion = await push(fallback.id, [file('fallback.jar', 'mod', 1000)])
		NodeAssert.equal(fallbackVersion.upload.core.id, 'core')

		// An owner whose Core runs privately keeps every share there alone, using no allowance.
		await report('core', [], { enabled: false })
		const alone = await call('CreateSharedInstance', { name: 'Alone' })
		const aloneVersion = await push(alone.id, [file('alone.jar', 'mod', 1000)])
		NodeAssert.equal(aloneVersion.upload.core.id, 'core')
		const aloneShare = (await usage()).shares.find((share) => share.id === alone.id)
		NodeAssert.deepEqual([aloneShare.counted, aloneShare.used], [false, 0])

		// Declining, or joining by link instead, answers the invitation too.
		for (const answer of ['decline', 'link']) {
			const invited = await call('CreateSharedInstance', { name: answer })
			await push(invited.id, [])
			await call('InviteInstanceUsers', { id: invited.id, userIds: ['friend'] })
			NodeAssert.equal(await unread('friend', invited.id), 1)
			if (answer === 'decline') await call('DeclinePendingInvite', { id: invited.id }, 'mra_friend')
			else {
				const { id: inviteId } = await call('CreateInvite', { id: invited.id })
				await call('AcceptInvite', { id: invited.id, inviteId }, 'mra_friend')
			}
			NodeAssert.equal(await unread('friend', invited.id), 0, answer)
		}

		// Players of a server read the share it follows without being members, until removed.
		const smp = await call('CreateSharedInstance', { name: 'SMP' })
		await push(smp.id, [])
		const srv1 = { coreId: 'core', serverId: 'srv1' }
		const server = { instanceId: smp.id, name: 'SMP server', port: 25570, outside: null }
		NodeAssert.deepEqual(await call('InvitePlayers', { ...srv1, ...server, userIds: ['friend'] }), {
			failed: [],
		})
		NodeAssert.equal(
			(await latestVersion(smp.id, 'mra_friend')).version,
			1,
			'an invited player previews it before accepting',
		)
		NodeAssert.equal(await unread('friend', smp.id), 1)
		await call('AcceptPendingInvite', { id: smp.id }, 'mra_friend')
		NodeAssert.equal(await unread('friend', smp.id), 0)
		NodeAssert.equal((await latestVersion(smp.id, 'mra_friend')).version, 1)
		// Players join at the Core's last reported address with the server's port.
		const linkedServer = async () =>
			(await call('GetSharedInstance', { id: smp.id }, 'mra_friend')).linkedServer
		NodeAssert.deepEqual(await linkedServer(), {
			domain: '192.168.1.2:25570',
			region: '',
			onlineStatus: null,
		})
		const linkedDomain = async () => (await linkedServer()).domain
		await db
			.prepare('UPDATE cores SET public_address = ? WHERE id = ?')
			.bind('https://203.0.113.7:16662', 'core')
			.run()
		NodeAssert.equal(await linkedDomain(), '203.0.113.7:25570', 'the outside address once reported')
		// The router's port is used while it is on the Core's public IP, and a write without one
		// keeps it. A stale outside on another IP loses to the public address the Core reports.
		const writePlayers = (outside) =>
			call('InvitePlayers', { ...srv1, ...server, outside, userIds: [] })
		await writePlayers({ ip: '203.0.113.7', port: 40000 })
		NodeAssert.equal(await linkedDomain(), '203.0.113.7:40000')
		await writePlayers(null)
		NodeAssert.equal(await linkedDomain(), '203.0.113.7:40000')
		await writePlayers({ ip: '198.51.100.4', port: 40000 })
		NodeAssert.equal(await linkedDomain(), '203.0.113.7:25570')
		await invalid(writePlayers({ ip: 'evil.example', port: 1 }))
		await db.prepare('UPDATE hosted_servers SET outside = NULL').run()
		await db.prepare('UPDATE cores SET public_address = NULL WHERE id = ?').bind('core').run()
		const members = async (share) =>
			(await call('ListInstanceUsers', { id: share })).users.map((user) => user.id)
		const players = async (ref = srv1) =>
			(await call('ListPlayers', ref)).users.map((user) => user.id)
		NodeAssert.deepEqual(await members(smp.id), ['owner'], 'a player is not a member')
		NodeAssert.deepEqual(await players(), ['friend'])
		// A member by the share's link, and a player by the server's link.
		const shareLink = await call('CreateInvite', { id: smp.id })
		await call('AcceptInvite', { id: smp.id, inviteId: shareLink.id }, 'mra_stranger')
		const serverLink = await call('CreatePlayerLink', { ...srv1, ...server, maxUses: 5 })
		NodeAssert.deepEqual(
			(await call('ListInvites', { id: smp.id })).map((invite) => invite.id),
			[shareLink.id],
			"a server's links are listed with its players",
		)
		await call('AcceptInvite', { id: smp.id, inviteId: serverLink.id }, 'mra_other')
		NodeAssert.equal((await latestVersion(smp.id, 'mra_other')).version, 1)
		// A member joins the share, a player the server.
		NodeAssert.deepEqual(await members(smp.id), ['owner', 'stranger'])
		NodeAssert.deepEqual(await players(), ['friend', 'other'])
		// A new version reaches its players and members live, so an open page shows the update.
		const stranger = await listen('stranger')
		await push(smp.id, [])
		await Promise.all([told(smp.id, 'versions'), stranger.told(smp.id, 'versions')])
		stranger.live.close()
		// Only the Core's owner or the share's owner removes a player; removal ends their access.
		await refused(
			call('RemovePlayers', { ...srv1, userIds: ['friend'] }, 'mra_stranger'),
			'Forbidden',
		)
		// Every earlier event came before the version's on this socket, so all have landed.
		events.length = 0
		await call('RemovePlayers', { ...srv1, userIds: ['friend'] })
		await told(smp.id)
		// A server's players are told when the share it follows is deleted.
		const closing = await call('CreateSharedInstance', { name: 'Closing' })
		await push(closing.id, [])
		await call('InvitePlayers', {
			coreId: 'core',
			serverId: 'srv9',
			instanceId: closing.id,
			name: 'Closing server',
			port: 25571,
			outside: null,
			userIds: ['friend'],
		})
		await call('AcceptPendingInvite', { id: closing.id }, 'mra_friend')
		await call('DeleteSharedInstance', { id: closing.id })
		await told(closing.id)
		live.close()
		await refused(latestVersion(smp.id, 'mra_friend'), 'NotMember')
		await refused(call('GetSharedInstance', { id: smp.id }, 'mra_friend'), 'NotMember')
		// A member's server passes the share on to its players only while its owner is a member.
		await call('AcceptInvite', { id: smp.id, inviteId: shareLink.id }, 'mra_other')
		const srv2 = { coreId: 'core2', serverId: 'srv2' }
		const memberServer = { instanceId: smp.id, name: 'Other SMP', port: 25565, outside: null }
		const memberLink = await call(
			'CreatePlayerLink',
			{ ...srv2, ...memberServer, maxUses: 5 },
			'mra_other',
		)
		// Its link shows the server and its owner, not the instance's members.
		const serverPreview = await backend.call('GetInvite', { id: memberLink.id })
		NodeAssert.deepEqual(
			[
				serverPreview.instanceId,
				serverPreview.instanceName,
				serverPreview.inviter.id,
				serverPreview.instanceUsers,
			],
			[smp.id, 'Other SMP', 'other', []],
		)
		await call('AcceptInvite', { id: smp.id, inviteId: memberLink.id }, 'mra_friend')
		NodeAssert.equal((await latestVersion(smp.id, 'mra_friend')).version, 2)
		// Players do not see the member list.
		await refused(call('ListInstanceUsers', { id: smp.id }, 'mra_friend'), 'Forbidden')
		// Each Core's owner sees their server's links.
		NodeAssert.deepEqual(
			(await call('ListPlayerLinks', srv2, 'mra_other')).map((invite) => invite.id),
			[memberLink.id],
		)
		NodeAssert.deepEqual(
			(await call('ListPlayerLinks', srv1)).map((invite) => invite.id),
			[serverLink.id],
		)
		// Checked when read: a member whose membership lapses no longer passes it on.
		const setJoined = (value) =>
			db
				.prepare(
					'UPDATE shared_instance_users SET joined_at = ? WHERE instance_id = ? AND user_id = ?',
				)
				.bind(value, smp.id, 'other')
				.run()
		await setJoined(null)
		await refused(latestVersion(smp.id, 'mra_friend'), 'NotMember')
		await setJoined(JOINED_AT)
		await latestVersion(smp.id, 'mra_friend')
		// Kicking the member drops their server, its players, and its links.
		await call('RemoveInstanceUsers', { id: smp.id, userIds: ['other'] })
		await refused(latestVersion(smp.id, 'mra_friend'), 'NotMember')
		NodeAssert.equal(
			await db
				.prepare('SELECT 1 FROM hosted_servers WHERE core_id = ? AND server_id = ?')
				.bind('core2', 'srv2')
				.first(),
			null,
		)
		await refused(backend.call('GetInvite', { id: memberLink.id }), 'NotFound')
		// A Core that deletes or unlinks a server drops its players and links.
		await latestVersion(smp.id, 'mra_other') // still a player of srv1
		await call('ForgetPlayers', { serverId: 'srv1', shareId: null }, 'amc_core')
		await refused(latestVersion(smp.id, 'mra_other'), 'NotMember')
		await refused(backend.call('GetInvite', { id: serverLink.id }), 'NotFound')
		// A server that follows another share drops its players: they were given the old one.
		const rejoin = await call('CreatePlayerLink', { ...srv1, ...server, maxUses: 1 })
		await call('AcceptInvite', { id: smp.id, inviteId: rejoin.id }, 'mra_other')
		await latestVersion(smp.id, 'mra_other')
		const next = await call('CreateSharedInstance', { name: 'Next' })
		await call('CreatePlayerLink', { ...srv1, ...server, instanceId: next.id, maxUses: 1 })
		await refused(latestVersion(smp.id, 'mra_other'), 'NotMember')
		NodeAssert.deepEqual((await call('ListPlayers', srv1)).users, [])
		// The Core's late forget of the old share keeps the players of the one it follows now.
		await call('InvitePlayers', { ...srv1, ...server, instanceId: next.id, userIds: ['friend'] })
		const forgetShare = (shareId) =>
			call('ForgetPlayers', { serverId: 'srv1', shareId }, 'amc_core')
		await forgetShare(smp.id)
		NodeAssert.deepEqual(await players(), ['friend'])
		await forgetShare(next.id)
		NodeAssert.deepEqual(await players(), [])

		// A Core writes the share of its own server-first server with its key, on its own calls.
		const asCore = (tag, payload, core = 'core') => call(tag, payload, `amc_${core}`)
		const serverShare = await asCore('CreateServerShare', { name: 'Server', serverId: 'server' })
		NodeAssert.deepEqual(
			await asCore('CreateServerShare', { name: 'Server', serverId: 'server' }),
			serverShare,
		)
		// Its owner hears of its members as they would of a share they made.
		const owner = await listen('owner')
		await db
			.prepare(
				"INSERT INTO shared_instance_users (instance_id,user_id,join_type,joined_at) VALUES (?,?,'invite',?)",
			)
			.bind(serverShare.id, 'friend', JOINED_AT)
			.run()
		await call('RemoveInstanceUsers', { id: serverShare.id, userIds: ['friend'] }, 'mra_friend')
		await owner.told(serverShare.id)
		owner.live.close()
		// The Core sets its server's share icon with its key, as the owner would with their session.
		const serverIcon = png()
		await asCore('SetServerShareIcon', { id: serverShare.id, image: serverIcon })
		const uploaded = await call('GetSharedInstance', { id: serverShare.id })
		NodeAssert.deepEqual(
			Buffer.from(await (await backend.fetch(uploaded.icon)).arrayBuffer()),
			serverIcon,
		)
		await asCore('SetServerShareGeneratedIcon', { id: serverShare.id, icon: iconConfig })
		NodeAssert.deepEqual(
			(await call('GetSharedInstance', { id: serverShare.id })).iconConfig,
			iconConfig,
		)
		NodeAssert.equal((await backend.fetch(uploaded.icon)).status, 404, 'the replaced image is gone')
		await asCore('RemoveServerShareIcon', { id: serverShare.id })
		NodeAssert.equal((await call('GetSharedInstance', { id: serverShare.id })).iconConfig, null)
		// A Core key is no session, and a session is no Core key.
		await refused(
			call('CreateSharedInstance', { name: 'Server' }, 'amc_core'),
			'InvalidCredentials',
		)
		await refused(
			call('GetLatestShareVersion', { id: serverShare.id }, 'mra_owner'),
			'InvalidCredentials',
		)
		// A server installed from a modpack shares it, with the pack files players do not get.
		const removedFiles = [
			{ type: 'version', versionId: 'PACKMOD1' },
			{ type: 'path', parent: 'mods', filename: 'server-only.jar' },
		]
		const packVersion = (overrides) =>
			asCore('CreateServerShareVersion', {
				id: serverShare.id,
				...newVersion({ removedFiles, ...overrides }),
			})
		await refused(packVersion({}), 'InvalidInput')
		const outside = { type: 'path', parent: 'config', filename: 'a.toml' }
		const notAddon = { type: 'path', parent: 'mods', filename: 'notes.txt' }
		// The App refuses a name that is not one safe file name.
		const backslash = { type: 'path', parent: 'mods', filename: 'a\\b.jar' }
		const device = { type: 'path', parent: 'mods', filename: 'con.jar' }
		for (const bad of [outside, notAddon, backslash, device])
			await refused(
				packVersion({ modpackId: 'PACKVER1', removedFiles: [bad] }),
				'InvalidInput',
				JSON.stringify(bad),
			)
		await packVersion({ modpackId: 'PACKVER1' })
		const shared = await asCore('GetLatestShareVersion', { id: serverShare.id })
		NodeAssert.equal(shared.manifest.content.modpackId, 'PACKVER1')
		NodeAssert.deepEqual(shared.manifest.content.removedFiles, removedFiles)
		// A Core picks its own id when it pairs, so a matching core_id is not enough: a share whose
		// owner is not the Core's owner stays out of its reach.
		const moveShare = (core) =>
			db
				.prepare('UPDATE shared_instances SET core_id = ? WHERE id = ?')
				.bind(core, serverShare.id)
				.run()
		await moveShare('core2')
		for (const [tag, payload] of [
			['RenameServerShare', { id: serverShare.id, name: 'Taken' }],
			['RemoveServerShareIcon', { id: serverShare.id }],
			['CreateServerShare', { name: 'Taken', serverId: 'server' }],
		])
			await refused(asCore(tag, payload, 'core2'), 'Forbidden', tag)
		// Reading is a member's, so a Core whose owner is not one learns that and stops following.
		await refused(
			asCore('GetLatestShareVersion', { id: serverShare.id }, 'core2'),
			'NotMember',
			'GetLatestShareVersion',
		)
		await moveShare('core')
		// An owner who may not share any more can still delete a share.
		const leaving = await asCore('CreateServerShare', { name: 'Leaving', serverId: 'leaving' })
		await db.prepare('INSERT INTO sharing_blacklist (user_id) VALUES (?)').bind('owner').run()
		await refused(asCore('RenameServerShare', { id: leaving.id, name: 'Still' }), 'Forbidden')
		await asCore('DeleteServerShare', { id: leaving.id })
		await db.prepare('DELETE FROM sharing_blacklist WHERE user_id = ?').bind('owner').run()

		// A server following a share: the Core reads it as its owner, who must read it now.
		const readAs = (share, core = 'core') => asCore('GetLatestShareVersion', { id: share }, core)
		const strangers = await call('CreateSharedInstance', { name: 'Private' }, 'mra_stranger')
		const join = (share, user) =>
			db
				.prepare(
					"INSERT INTO shared_instance_users (instance_id,user_id,join_type,joined_at) VALUES (?,?,'invite',?)",
				)
				.bind(share, user, JOINED_AT)
				.run()
		const leave = (share, user) =>
			db
				.prepare('DELETE FROM shared_instance_users WHERE instance_id = ? AND user_id = ?')
				.bind(share, user)
				.run()
		await refused(readAs(strangers.id), 'NotMember')
		await join(strangers.id, 'owner')
		await refused(readAs(strangers.id), 'NotFound')
		// Another account's Core reads for its own owner only, not for a member's.
		await refused(readAs(strangers.id, 'core2'), 'NotMember')
		await leave(strangers.id, 'owner')
		await refused(readAs(strangers.id), 'NotMember')
		// A Core's read gets no owner extras, even of its owner's share still uploading.
		const coreRead = await readAs(alone.id)
		NodeAssert.equal(coreRead.ready, false)
		NodeAssert.equal(coreRead.upload, undefined)
		NodeAssert.equal(coreRead.reports, undefined)
		NodeAssert.ok((await latestVersion(alone.id)).upload)
		// A member's Core sees a version once it is ready, as the member does.
		const unready = { id: alone.id, version: coreRead.version }
		await join(alone.id, 'other')
		await refused(asCore('GetShareVersion', unready, 'core2'), 'NotFound')
		NodeAssert.equal(
			(await asCore('GetShareVersion', unready)).ready,
			false,
			"the owner's Core reads it",
		)
		await leave(alone.id, 'other')

		// Removing the Core from the account deletes its server-first shares.
		await call('RemoveCore', { id: 'core' })
		NodeAssert.equal(
			await db.prepare('SELECT 1 FROM shared_instances WHERE id = ?').bind(serverShare.id).first(),
			null,
		)
		// Modpack files the owner turned off are kept with the version, by the App's own rules.
		const pack = await call('CreateSharedInstance', { name: 'Pack' })
		const removed = [
			{ type: 'version', versionId: 'AAAABBBB' },
			{ type: 'path', parent: 'mods', filename: 'extra.jar.disabled' },
		]
		const withRemoved = (removedFiles, modpackId = 'PACKPACK') =>
			call('CreateVersion', { id: pack.id, ...newVersion({ modpackId, removedFiles }) })
		for (const [bad, modpack] of [
			[[removed[0]], null],
			[[{ type: 'path', parent: 'config', filename: 'a.jar' }]],
			[[{ type: 'path', parent: 'mods', filename: 'a.txt' }]],
			[[{ type: 'path', parent: 'mods', filename: '../a.jar' }]],
			[[{ type: 'other' }]],
		])
			await invalid(withRemoved(bad, modpack), JSON.stringify(bad))
		await withRemoved(removed)
		NodeAssert.deepEqual((await latestVersion(pack.id)).manifest.content.removedFiles, removed)

		// One invite names many users in one write: the inviter is skipped, someone who blocked
		// them or keeps invites to friends fails, and each invitee is told once, when it is ready.
		for (const user of ['open', 'blocker']) {
			await backend.account(user)
			await db
				.prepare('UPDATE users SET preferences = ? WHERE id = ?')
				.bind(JSON.stringify({ social: { sharedInstancesPrivacy: 'everyone' } }), user)
				.run()
		}
		await db.prepare("INSERT INTO blocks (user_id,blocked_id) VALUES ('blocker','owner')").run()
		const batch = await call('CreateSharedInstance', { name: 'Batch' })
		NodeAssert.deepEqual(
			await call('InviteInstanceUsers', {
				id: batch.id,
				userIds: ['owner', 'friend', 'open', 'stranger', 'blocker'],
			}),
			{ failed: ['stranger', 'blocker'] },
		)
		await push(batch.id, [])
		await call('InviteInstanceUsers', { id: batch.id, userIds: ['open'] })
		NodeAssert.deepEqual(
			await Promise.all(['friend', 'open', 'stranger'].map((user) => unread(user, batch.id))),
			[1, 1, 0],
		)

		// Making a link drops the share's expired ones.
		const stale = await call('CreateInvite', { id: batch.id })
		await db
			.prepare("UPDATE shared_instance_invites SET expiration = '2020-01-01' WHERE id = ?")
			.bind(stale.id)
			.run()
		const fresh = await call('CreateInvite', { id: batch.id })
		NodeAssert.deepEqual(
			(
				await db
					.prepare('SELECT id FROM shared_instance_invites WHERE instance_id = ?')
					.bind(batch.id)
					.all()
			).results.map((row) => row.id),
			[fresh.id],
		)

		// A moderator bars accounts from sharing in one write; a barred account's session is
		// refused on every sharing call, and lifting the ban lets it back in.
		await db.prepare("UPDATE users SET role = 'moderator' WHERE id = 'stranger'").run()
		const barred = { userIds: ['friend', 'open'] }
		await call('BlacklistUsers', barred, 'mra_stranger')
		// Whether an account is barred is for it and moderators to know.
		const isBarred = (userId, user) => call('GetBlacklistStatus', { userId }, user)
		NodeAssert.deepEqual(await isBarred('friend', 'mra_stranger'), { blacklisted: true })
		NodeAssert.deepEqual(await isBarred('friend', 'mra_friend'), { blacklisted: true })
		await refused(isBarred('friend', 'mra_owner'), 'Forbidden')
		for (const user of ['mra_friend', 'mra_open'])
			await refused(call('GetSharedInstance', { id: batch.id }, user), 'Forbidden', user)
		await call('UnblacklistUsers', barred, 'mra_stranger')
		await call('AcceptPendingInvite', { id: batch.id }, 'mra_open')
		NodeAssert.equal((await call('GetSharedInstance', { id: batch.id }, 'mra_open')).name, 'Batch')
	} finally {
		await backend.dispose()
	}
})
