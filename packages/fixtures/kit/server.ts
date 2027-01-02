import * as NodeFS from 'node:fs'
import type { Server as CoreServer } from '@amberite/contracts/core'
import type { ModLoader } from '@amberite/contracts/engine'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Stream from 'effect/Stream'

import { rpc } from '../src/backend.ts'
import { type App, type Core, FixtureError, step } from '../src/context.ts'
import { engine, onCore, onCoreFiles } from '../src/engine.ts'
import { expectIcon, ICON, installed } from './instance.ts'
import { pinnedVersion } from './mods.ts'

export interface Server {
	readonly kind: 'server'
	readonly id: string
	readonly name: string
	readonly core: Core
	/** The share its players read, or `null` when it has none. */
	readonly share: string | null
}

/**
 * A server on `core`, made and installed by the Core as its owner. `players` are invited from
 * the Play tab and have joined: each has the server's instance installed. With `running`, it is
 * started and has finished starting. With `pack`, the `.mrpack` at that path is then uploaded over
 * it, as setup and Installation settings upload one, and installed.
 */
export async function server(
	core: Core,
	spec: {
		readonly name: string
		readonly gameVersion: string
		readonly loader?: ModLoader
		/** The newest when left out. */
		readonly loaderVersion?: string
		/** Names from `mods.ts`, or Modrinth version ids. */
		readonly mods?: ReadonlyArray<string>
		readonly players?: ReadonlyArray<App>
		readonly running?: boolean
		readonly pack?: string | URL
	},
): Promise<Server> {
	// A first install downloads Minecraft, the loader and Java; the call answers once it is done.
	const id = await step(`the Core installs "${spec.name}"`, () =>
		onCore(core, (rpc) =>
			Effect.gen(function* () {
				const { serverId } = yield* rpc.CreateServer({ name: spec.name })
				yield* rpc.InstallLoader({
					serverId,
					loader: spec.loader ?? 'vanilla',
					loaderVersion: spec.loaderVersion ?? null,
					gameVersion: spec.gameVersion,
				})
				return serverId
			}),
		),
	)
	for (const mod of spec.mods ?? [])
		await engine(core, (rpc) =>
			rpc.AddProjectFromVersion({
				instanceId: id,
				versionId: pinnedVersion(mod, spec.loader ?? 'vanilla', spec.gameVersion),
				reason: 'standalone',
				dependentOnVersionId: null,
			}),
		)
	const players = spec.players ?? []
	const share = players.length > 0 ? await invite(core, id, spec.name, players) : null
	if (spec.pack) {
		const pack = NodeFS.readFileSync(spec.pack)
		await step(`a pack is uploaded over "${spec.name}"`, async () => {
			await onCoreFiles(core, (files) =>
				files.installModpack({
					params: { serverId: id },
					headers: {},
					payload: Stream.make(new Uint8Array(pack)),
				}),
			)
			await watchServer(core, id, (now) => !now.installing)
			// The install lets the server go however it ended; a failed run waits to be resumed.
			const failed = await onCore(core, (rpc) =>
				rpc.WatchWorkflows().pipe(
					Stream.runHead,
					Effect.map((runs) =>
						Option.getOrElse(runs, () => []).find(
							(run) => run.instanceId === id && run.status._tag === 'Failed',
						),
					),
				),
			)
			if (failed?.status._tag === 'Failed')
				throw new FixtureError({
					message: `The pack did not install on "${spec.name}": ${failed.status.error.message}`,
				})
		})
	}
	if (spec.running) {
		await step(`"${spec.name}" starts`, async () => {
			await onCore(core, (rpc) => rpc.SetPower({ serverId: id, action: 'start' }))
			await watchServer(core, id, (now) => now.power === 'running')
		})
	}
	return { kind: 'server', id, name: spec.name, core, share }
}

/** The server `id` once `done` holds for it, as the Core's server list shows it. */
export function watchServer(
	core: Core,
	id: string,
	done: (server: CoreServer) => boolean,
): Promise<CoreServer> {
	return onCore(core, (rpc) =>
		rpc.WatchServers().pipe(
			Stream.map((servers) => servers.find((each) => each.serverId === id)),
			Stream.filter((server): server is CoreServer => server !== undefined && done(server)),
			Stream.runHead,
			Effect.flatMap(Effect.fromOption),
		),
	)
}

/** Shares the server and has each of `players` join it from an invite. Returns the share. */
async function invite(core: Core, id: string, name: string, players: ReadonlyArray<App>) {
	if (!core.owner)
		throw new FixtureError({ message: 'Players need a Core with an owner to invite them.' })
	const owner = core.owner
	const { sharedInstanceId: share } = await onCore(core, (rpc) =>
		rpc.ShareServer({ serverId: id, filePaths: [], removedPaths: [], restart: false }),
	)
	await engine(core, (rpc) => rpc.SetEditedInstanceIcon({ instanceId: id, ...ICON }))
	await expectIcon(share, name)
	const { net } = await watchServer(core, id, () => true)
	const invited = await rpc(owner, 'InvitePlayers', {
		coreId: core.id,
		serverId: id,
		userIds: players.map((player) => player.account.id),
		instanceId: share,
		name,
		port: net.gamePort,
		outside: null,
	})
	if (invited.failed.length > 0)
		throw new FixtureError({
			message: `${owner.name} could not invite players to "${name}": ${invited.failed.join(', ')}. An invite needs them to be friends.`,
		})
	for (const player of players) {
		await engine(player, (rpc) =>
			rpc.AcceptPendingSharedInstanceInvite({ sharedInstanceId: share }),
		)
		const joined = `local:${crypto.randomUUID()}`
		await step(`${player.name} joins "${name}"`, () =>
			installed(player, joined, (rpc) =>
				rpc.CreateSharedInstance({
					instanceId: joined,
					sharedInstanceId: share,
					name,
					managerId: null,
					serverManagerName: name,
					serverManagerIconUrl: null,
					instanceIconUrl: null,
					instanceIconConfig: ICON.config,
				}),
			),
		)
	}
	return share
}
