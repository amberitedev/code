import * as NodeCrypto from 'node:crypto'
import * as NodeFS from 'node:fs'
import * as NodePath from 'node:path'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Stream from 'effect/Stream'
import { expect } from 'e2e'

import { finished } from '../kit/instance.ts'
import { engine, friends, instance, sql, stack, test, until } from './amberite.ts'

const FILE = 'config/greeting.txt'

test('a share reaches its members, takes updates, and its replica pulls it', async ({
	amberite,
	app,
	screen,
}) => {
	// Both Cores are bob's, so neither is the owner's and the share takes a home and a replica.
	const { alice, bob, cores, pack } = await amberite.seed(async () => {
		const { alice, bob, cores } = await stack({
			apps: ['alice', 'bob'],
			cores: [{ owner: 'bob' }, { owner: 'bob' }],
		})
		await friends(alice, bob)
		const pack = await instance(alice, {
			name: 'Shared Pack',
			gameVersion: '1.21.1',
			files: { [FILE]: 'hello v1' },
			sharedWith: [bob],
		})
		return { alice, bob, cores, pack }
	})
	const share = pack.share!

	const [copy] = await sql(
		bob,
		'SELECT i.id, i.path FROM instances i JOIN instance_links l ON l.instance_id = i.id WHERE l.shared_instance_id = ?',
		[share],
	)
	const bobs = {
		id: String(copy!.id),
		file: NodePath.join(bob.dir, 'profiles', String(copy!.path), FILE),
	}
	expect(NodeFS.readFileSync(bobs.file, 'utf8')).toBe('hello v1')

	NodeFS.writeFileSync(NodePath.join(pack.dir, FILE), 'hello v2')
	const preview = await engine(alice, (rpc) =>
		rpc.GetSharedInstancePublishPreview({ instanceId: pack.id }),
	)
	await engine(alice, (rpc) =>
		rpc.PublishSharedInstance({
			instanceId: pack.id,
			filePaths: (preview?.files ?? []).filter((file) => !file.blocked).map((file) => file.path),
			removedPaths: [],
			serverCoreId: null,
		}),
	)

	const update = await engine(bob, (rpc) =>
		rpc
			.WatchSharedInstanceUpdatePreview({ instanceId: bobs.id })
			.pipe(Stream.runHead, Effect.map(Option.getOrNull)),
	)
	expect(update?.updateAvailable).toBe(true)
	await amberite.open(bob, `/instance/${encodeURIComponent(bobs.id)}`)
	// Bob's copy has its own instance page, which he plays it from.
	await expect(screen.getByRole('heading', { name: 'Shared Pack' })).toBeVisible()
	await expect(screen.getByRole('button', { name: 'Play' })).toBeVisible()
	await app.screenshot('member-sees-update')

	await finished(
		bob,
		await engine(bob, (rpc) =>
			rpc.ApplyShareDiscard({
				runId: NodeCrypto.randomUUID(),
				instanceId: bobs.id,
				share: { _tag: 'Latest' },
			}),
		),
	)
	expect(NodeFS.readFileSync(bobs.file, 'utf8')).toBe('hello v2')
	await amberite.open(bob, `/instance/${encodeURIComponent(bobs.id)}`)
	await expect(screen.getByRole('heading', { name: 'Shared Pack' })).toBeVisible()
	await app.screenshot('member-updated')

	const [placed] = await sql('backend', 'SELECT home, replica FROM shared_instances WHERE id = ?', [
		share,
	])
	const replica = cores.find((core) => core.id === placed?.replica)
	expect(replica, `the share should have a replica, but it has ${placed?.replica}`).toBeDefined()

	// The backend orders the copy over the replica's link as the home confirms the version.
	const pulled = await until('the replica holds a version', async () => {
		const [row] = await sql(
			'backend',
			`SELECT v.version FROM shared_instance_versions v
				JOIN core_holdings h ON h.version_hash = v.version_hash AND h.core_id = ?
				WHERE v.instance_id = ? ORDER BY v.version DESC LIMIT 1`,
			[replica!.id, share],
		)
		return row?.version
	})
	expect(pulled).toBe(update!.latestVersion)

	// And orders both to drop the files once the share is gone, long before their next full report.
	await engine(alice, (rpc) => rpc.UnpublishSharedInstance({ instanceId: pack.id }))
	const kept = (core: (typeof cores)[number]) =>
		NodeFS.readdirSync(NodePath.join(core.dir, 'store', 'versions')).filter((name) =>
			/^[0-9a-f]{64}\.json$/.test(name),
		)
	await until('both Cores dropped the share', async () =>
		cores.every((core) => kept(core).length === 0) ? true : undefined,
	)
})
