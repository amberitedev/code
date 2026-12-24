import { Cores } from '@amberite/client-runtime/core'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Where } from '@amberite/client-runtime/instances'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { InstanceGroups } from '@amberite/client-runtime/queries/playing/InstanceGroups'
import { AccountShareStorage } from '@amberite/client-runtime/queries/sharing'
import { InstanceLink, InstanceUpdate } from '@amberite/contracts/engine'
import { MinecraftAccountRequired, QuickPlay } from '@amberite/contracts/playing'
import { Dialog, Opener } from '@rsfx/platform-tauri'
import { SecureRandom } from 'effect/crypto'
import * as Arr from 'effect/Array'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command } from 'effect/ui'

import { engines, onEngine } from '../content/engineCall.ts'
import { joinAddress } from '../servers/servers.ts'
import { GroupMembership } from './library.ts'

/** Why an action on an instance did not happen, as the user reads it. */
export class ActionFailed extends Schema.TaggedError<ActionFailed>()('ActionFailed', {
	reason: Schema.String,
}) {
	override get message(): string {
		return this.reason
	}
}

const failed = (error: { readonly message: string }) => new ActionFailed({ reason: error.message })

/**
 * Starts the instance's game. It fails with `MinecraftAccountRequired` when no Minecraft account
 * is signed in. `Processes` follows the game once it runs.
 */
export class PlayInstance extends Command.Service<PlayInstance>()('playing/PlayInstance', {
	args: { instanceId: Schema.String, quickPlay: QuickPlay },
	error: Schema.Union([MinecraftAccountRequired, ActionFailed]),
}) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => (args) => play(desktop, args)),
	)
}

const play = (desktop: Desktop['Service'], args: { instanceId: string; quickPlay: QuickPlay }) =>
	desktop
		.PlayInstance(args)
		.pipe(
			Effect.mapError((error) =>
				error._tag === 'MinecraftAccountRequired' ? error : failed(error),
			),
		)

const joining = (address: string | null): QuickPlay =>
	address === null ? { _tag: 'None' } : { _tag: 'Server', address }

/** Whether an instance with `link` plays the server project `projectId`. */
export const playsServerProject = (link: InstanceLink | null, projectId: string) =>
	link?._tag === 'ServerProject'
		? link.projectId === projectId
		: link?._tag === 'ServerProjectModpack' && link.serverProjectId === projectId

/**
 * Joins a server project's server from the installed instance that plays it, first putting the
 * server Modrinth lists in that instance's server list, as the old App did. Answers that
 * instance's id, or `null` when none is installed.
 */
export class JoinServerProject extends Command.Service<JoinServerProject>()(
	'playing/JoinServerProject',
	{
		args: { projectId: Schema.String },
		success: Schema.NullOr(Schema.String),
		error: Schema.Union([MinecraftAccountRequired, ActionFailed]),
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const desktop = yield* Desktop
			const modrinth = yield* Modrinth
			return Effect.fn('JoinServerProject')(function* ({ projectId }) {
				const instances = yield* engine
					.WatchInstances()
					.pipe(Stream.runHead, Effect.mapError(failed))
				const instance = Option.flatMap(instances, (all) =>
					Arr.findFirst(all, ({ link }) => playsServerProject(link, projectId)),
				)
				if (Option.isNone(instance)) return null
				const instanceId = instance.value.id
				const project = yield* modrinth.api.projectsV3
					.getProject({ params: { id: projectId } })
					.pipe(Effect.mapError(failed))
				const address = project.minecraftJavaServer?.address ?? null
				if (address !== null)
					yield* engine
						.EnsureManagedInstanceServer({ instanceId, name: project.name, address })
						.pipe(Effect.mapError(failed))
				yield* play(desktop, { instanceId, quickPlay: joining(address) })
				return instanceId
			})
		}),
	)
}

/**
 * Joins a server on one of the account's Cores from the installed instance that follows its
 * share. Answers that instance's id, or `null` when none is installed.
 */
export class JoinHostedServer extends Command.Service<JoinHostedServer>()(
	'playing/JoinHostedServer',
	{
		args: { serverId: Schema.String },
		success: Schema.NullOr(Schema.String),
		error: Schema.Union([MinecraftAccountRequired, ActionFailed]),
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const engine = yield* Engine
			const desktop = yield* Desktop
			const cores = yield* Cores
			const serverOn = (coreId: string, serverId: string) =>
				Effect.scoped(
					Effect.flatMap(cores.client(coreId), (core) => Stream.runHead(core.WatchServers())),
				).pipe(
					Effect.map(Option.flatMap(Arr.findFirst((server) => server.serverId === serverId))),
					// A Core that is off cannot hold the server we can join now.
					Effect.orElseSucceed(Option.none),
				)
			return Effect.fn('JoinHostedServer')(function* ({ serverId }) {
				const account = yield* desktop.WatchAccount().pipe(Stream.runHead, Effect.mapError(failed))
				const listed = Option.match(account, {
					onNone: () => [],
					onSome: (state) => (state._tag === 'Known' ? state.cores : []),
				})
				const found = yield* Effect.forEach(listed, (core) => serverOn(core.id, serverId), {
					concurrency: 'unbounded',
				})
				const server = Option.getOrNull(Option.firstSomeOf(found))
				if (server === null) return null
				const instances = yield* engine
					.WatchInstances()
					.pipe(Stream.runHead, Effect.mapError(failed))
				const instance = Option.flatMap(instances, (all) =>
					Arr.findFirst(
						all,
						({ sharedInstance }) =>
							server.sharedInstanceId !== null && sharedInstance?.id === server.sharedInstanceId,
					),
				)
				if (Option.isNone(instance)) return null
				yield* play(desktop, {
					instanceId: instance.value.id,
					quickPlay: joining(joinAddress(server)),
				})
				return instance.value.id
			})
		}),
	)
}

/** Stops the instance's running game. */
export class StopInstance extends Command.Service<StopInstance>()('playing/StopInstance', {
	args: { instanceId: Schema.String },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine.KillInstance({ id: instanceId }).pipe(Effect.mapError(failed)),
		),
	)
}

/** Opens the instance's folder, or one of its worlds', in the system's file manager, or copies its path. */
export class UseInstanceFolder extends Command.Service<UseInstanceFolder>()(
	'playing/UseInstanceFolder',
	{
		args: {
			instanceId: Schema.String,
			use: Schema.Literals(['open', 'copy']),
			world: Schema.optional(Schema.String),
		},
		error: ActionFailed,
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const opener = yield* Opener.Opener
			return ({ instanceId, use, world }) =>
				desktop.GetInstancePath({ instanceId }).pipe(
					Effect.map((path) => (world === undefined ? path : `${path}/saves/${world}`)),
					Effect.flatMap((path) =>
						use === 'open'
							? opener.openPath(path)
							: Effect.tryPromise({
									try: () => navigator.clipboard.writeText(path),
									catch: () => new Opener.OpenerError({ message: 'Could not copy the path.' }),
								}),
					),
					Effect.mapError(failed),
				)
		}),
	)
}

/** Hides the instance from the library, or shows it again. */
export class SetInstanceHidden extends Command.Service<SetInstanceHidden>()(
	'playing/SetInstanceHidden',
	{ args: { instanceId: Schema.String, hidden: Schema.Boolean }, error: ActionFailed },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ instanceId, hidden }) =>
					desktop.SetInstanceHidden({ instanceId, hidden }).pipe(Effect.mapError(failed)),
		),
	)
}

/** Replaces the instance's groups, Favorites among them. */
export class SetInstanceGroups extends Command.Service<SetInstanceGroups>()(
	'playing/SetInstanceGroups',
	{
		args: { instanceId: Schema.String, groupIds: Schema.Array(Schema.String) },
		error: ActionFailed,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ instanceId, groupIds }) =>
					desktop
						.SetInstanceGroupMemberships({ updates: [{ instanceId, groupIds }] })
						.pipe(Effect.mapError(failed)),
		),
	)
}

/** Replaces the groups of several instances at once. It shows right away, and goes back if it fails. */
export class SetGroupMemberships extends Command.Service<SetGroupMemberships>()(
	'playing/SetGroupMemberships',
	{
		args: { updates: Schema.Array(GroupMembership) },
		error: ActionFailed,
		optimistic: ({ updates }) => [
			InstanceGroups.patch({}, ({ groups, memberships }) => ({
				groups,
				memberships: {
					...memberships,
					...Object.fromEntries(updates.map(({ instanceId, groupIds }) => [instanceId, groupIds])),
				},
			})),
		],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ updates }) =>
					desktop.SetInstanceGroupMemberships({ updates }).pipe(Effect.mapError(failed)),
		),
	)
}

/**
 * A new library group, first after Favorites, with `members` added to it on top of the groups they
 * list. Answers its id.
 */
export class CreateInstanceGroup extends Command.Service<CreateInstanceGroup>()(
	'playing/CreateInstanceGroup',
	{
		args: {
			name: Schema.String,
			members: Schema.Array(GroupMembership),
		},
		success: Schema.String,
		error: ActionFailed,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) =>
			Effect.fn('CreateInstanceGroup')(function* ({ name, members }) {
				const { id } = yield* desktop.CreateInstanceGroup({ name })
				if (members.length > 0)
					yield* desktop.SetInstanceGroupMemberships({
						updates: members.map((member) => ({ ...member, groupIds: [...member.groupIds, id] })),
					})
				return id
			}, Effect.mapError(failed)),
		),
	)
}

export class RenameInstanceGroup extends Command.Service<RenameInstanceGroup>()(
	'playing/RenameInstanceGroup',
	{ args: { id: Schema.String, name: Schema.String }, error: ActionFailed },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ id, name }) =>
					desktop.RenameInstanceGroup({ id, name }).pipe(Effect.mapError(failed)),
		),
	)
}

/** Deletes the group. Its instances stay in the library. */
export class DeleteInstanceGroup extends Command.Service<DeleteInstanceGroup>()(
	'playing/DeleteInstanceGroup',
	{ args: { id: Schema.String }, error: ActionFailed },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ id }) =>
					desktop.DeleteInstanceGroup({ id }).pipe(Effect.mapError(failed)),
		),
	)
}

/** Orders the user's groups as `ids` lists them. */
export class SetInstanceGroupOrder extends Command.Service<SetInstanceGroupOrder>()(
	'playing/SetInstanceGroupOrder',
	{ args: { ids: Schema.Array(Schema.String) }, error: ActionFailed },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) =>
				({ ids }) =>
					desktop.SetInstanceGroupOrder({ ids }).pipe(Effect.mapError(failed)),
		),
	)
}

/** Deletes the instance and its folder. */
export class RemoveInstance extends Command.Service<RemoveInstance>()('playing/RemoveInstance', {
	args: { instanceId: Schema.String },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine.RemoveInstance({ id: instanceId }).pipe(Effect.mapError(failed)),
		),
	)
}

/**
 * Gives up a share this machine has no instance of: its owner deletes it for everyone, a member
 * leaves it.
 */
export class GiveUpShare extends Command.Service<GiveUpShare>()('playing/GiveUpShare', {
	args: { sharedInstanceId: Schema.String, owned: Schema.Boolean },
	error: ActionFailed,
	invalidates: () => [AccountShareStorage],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ sharedInstanceId, owned }) =>
					(owned
						? engine.UnpublishRemoteSharedInstance({ sharedInstanceId })
						: engine.LeaveRemoteSharedInstance({ sharedInstanceId })
					).pipe(Effect.mapError(failed)),
		),
	)
}

/** Copies the instance, its files included. The copy installs in the background. */
export class DuplicateInstance extends Command.Service<DuplicateInstance>()(
	'playing/DuplicateInstance',
	{ args: { instanceId: Schema.String, name: Schema.String }, error: ActionFailed },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId, name }) =>
					engine
						.CopyInstanceDiscard({
							instanceId: newInstanceId(),
							sourceInstanceId: instanceId,
							name,
						})
						.pipe(Effect.asVoid, Effect.mapError(failed)),
		),
	)
}

/**
 * Asks where to put a desktop shortcut that starts the instance, then writes it. Answers where it
 * went, or null when no place was picked.
 */
export class CreateShortcut extends Command.Service<CreateShortcut>()('playing/CreateShortcut', {
	args: { instanceId: Schema.String, instanceName: Schema.String },
	success: Schema.NullOr(Schema.String),
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const desktop = yield* Desktop
			const dialog = yield* Dialog.Dialog
			return ({ instanceId, instanceName }) =>
				Effect.gen(function* () {
					const outputPath = yield* dialog.save({ defaultPath: instanceName })
					if (outputPath === undefined) return null
					return yield* desktop
						.CreateShortcut({ instanceId, instanceName, outputPath })
						.pipe(Effect.mapError(failed))
				})
		}),
	)
}

/**
 * Sets the instance's icon to an image the user picks, or removes it. Answers false when no image
 * was picked.
 */
export class ChangeInstanceIcon extends Command.Service<ChangeInstanceIcon>()(
	'playing/ChangeInstanceIcon',
	{
		args: {
			where: Schema.optional(Where),
			instanceId: Schema.String,
			change: Schema.Literals(['pick', 'remove']),
		},
		success: Schema.Boolean,
		error: ActionFailed,
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const context = yield* engines
			const dialog = yield* Dialog.Dialog
			const fs = yield* FileSystem.FileSystem
			return ({ where = Where.cases.Local.make({}), instanceId, change }) =>
				change === 'remove'
					? onEngine(where, (engine) => engine.RemoveInstanceIcon({ instanceId })).pipe(
							Effect.as(true),
							Effect.catchTags({ NoIcon: () => Effect.succeed(true) }),
							Effect.mapError(failed),
							Effect.provide(context),
						)
					: Effect.gen(function* () {
							const path = yield* dialog.openFile({
								filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
							})
							if (path === undefined) return false
							const image = yield* fs.readFile(path)
							yield* onEngine(where, (engine) => engine.SetInstanceIcon({ instanceId, image }))
							return true
						}).pipe(Effect.mapError(failed), Effect.provide(context))
		}),
	)
}

/** A folder the user picks, or null when they pick none. */
export class PickFolder extends Command.Service<PickFolder>()('playing/PickFolder', {
	success: Schema.NullOr(Schema.String),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Dialog.Dialog,
			(dialog) => () => dialog.openDirectory().pipe(Effect.map((path) => path ?? null)),
		),
	)
}

/** The id a new local instance gets. The caller picks it, so a retried call joins the same run. */
export const newInstanceId = () => `local:${SecureRandom.uuidV4Unsafe()}`

/** Installs the instance's game again, over what is there. It runs in the background. */
export class RepairInstance extends Command.Service<RepairInstance>()('playing/RepairInstance', {
	args: { instanceId: Schema.String },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine
						.InstallExistingInstanceDiscard({
							runId: SecureRandom.uuidV4Unsafe(),
							instanceId,
							force: true,
						})
						.pipe(Effect.asVoid, Effect.mapError(failed)),
		),
	)
}

/** Saves changes to the instance's settings. A new game version or loader installs it again. */
export class EditInstance extends Command.Service<EditInstance>()('playing/EditInstance', {
	args: { instanceId: Schema.String, update: InstanceUpdate },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId, update }) =>
					engine.EditInstance({ id: instanceId, update }).pipe(
						Effect.andThen(() =>
							update.gameVersion === undefined &&
							update.loader === undefined &&
							update.loaderVersion === undefined
								? Effect.void
								: engine
										.InstallExistingInstanceDiscard({
											runId: SecureRandom.uuidV4Unsafe(),
											instanceId,
											force: false,
										})
										.pipe(Effect.asVoid),
						),
						Effect.mapError(failed),
					),
		),
	)
}

/** Hides the instance's crash notice. */
export class DismissCrash extends Command.Service<DismissCrash>()('playing/DismissCrash', {
	args: { instanceId: Schema.String },
	error: ActionFailed,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ instanceId }) =>
					engine.DismissCrash({ instanceId }).pipe(Effect.mapError(failed)),
		),
	)
}
