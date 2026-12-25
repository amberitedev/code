import { ContentGroups } from '@amberite/client-runtime/queries/content/ContentGroups'
import {
	InstanceContent,
	LinkedModpack,
	LinkedModpackContent,
} from '@amberite/client-runtime/queries/content/InstanceContent'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { ContentGroup, type ContentRow, ContentSide, SandboxMode } from '@amberite/contracts/engine'
import { Where } from '@amberite/client-runtime/instances'
import { Opener } from '@rsfx/platform-tauri'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Hex from 'effect/encoding/Hex'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { Command, Router } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'
import { enableSandbox, offersSandbox } from '../playing/sandbox.ts'
import { applyGroupChange, GroupChange } from './content-groups.ts'
import { engines, onEngine } from './engineCall.ts'
import { ContentChange, ContentMessage } from './message.ts'
import { tryEach } from './tryEach.ts'
import { upload } from './upload.ts'

const At = { where: Where, instanceId: Schema.String }
const Files = Schema.Array(Schema.instanceOf(File))

/** A server's files as a change will leave them, so that a click shows before its Core answers. */
const onServer = (
	{ where, instanceId }: { readonly where: Where; readonly instanceId: string },
	paths: ReadonlyArray<string>,
	change: <F extends Pick<ContentRow, 'enabled' | 'server'>>(file: F) => F,
) =>
	where._tag === 'Local'
		? []
		: [
				InstanceContent.patch({ where, instanceId }, (rows) =>
					rows.map((row) => (paths.includes(row.path) ? change(row) : row)),
				),
				LinkedModpackContent.patch({ where, instanceId }, (items) =>
					items.map((item) => (paths.includes(item.file_path) ? change(item) : item)),
				),
			]

/**
 * Changes files of the list, one after another; the list's watch shows each as it lands. One that
 * fails leaves the rest to go.
 */
export class ChangeContent extends Command.Service<ChangeContent>()('content/ChangeContent', {
	args: { ...At, paths: Schema.Array(Schema.String), change: ContentChange },
	success: ContentMessage,
	// A second click on a file waits for the first; other files don't.
	mode: 'queue',
	group: ['paths'],
	optimistic: ({ change, paths, ...at }) =>
		change === 'enable' || change === 'disable'
			? onServer(at, paths, (file) => ({ ...file, enabled: change === 'enable' }))
			: [],
	invalidates: ({ where, instanceId }) => [LinkedModpackContent.entry({ where, instanceId })],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, paths, change }) =>
					onEngine(where, (engine) =>
						tryEach(paths, (projectPath) =>
							Effect.gen(function* () {
								const file = { instanceId, projectPath }
								switch (change) {
									case 'enable':
									case 'disable':
										return yield* engine.ToggleProject({
											...file,
											desiredEnabled: change === 'enable',
										})
									case 'remove':
										return yield* engine.RemoveProject(file)
									case 'freeze':
									case 'unfreeze':
										return yield* engine.SetProjectLocked({
											...file,
											locked: change === 'freeze',
										})
								}
							}),
						),
					).pipe(
						Effect.map((failures) => {
							const [first] = failures
							if (first === undefined) return ContentMessage.FinishedChange({ paths })
							const failed = failures.map(({ item }) => item)
							const error = Option.getOrUndefined(Cause.findErrorOption(first.cause))
							// An instance's error says the rest itself.
							return error?._tag === 'FileBusy' && where._tag === 'Core'
								? ContentMessage.FileInUse({ paths, failed, change, path: error.path })
								: ContentMessage.FailedChange({
										paths,
										failed,
										change,
										reason: causeMessage(first.cause),
									})
						}),
						Effect.catchCause((cause) =>
							Effect.succeed(
								ContentMessage.FailedChange({
									paths,
									failed: paths,
									change,
									reason: causeMessage(cause),
								}),
							),
						),
						Effect.provideContext(context),
					),
		),
	)
}

/** Turns a server's file on or off for the server or for its players. */
export class SetSides extends Command.Service<SetSides>()('content/SetSides', {
	args: {
		...At,
		path: Schema.String,
		sides: Schema.Array(Schema.Struct({ side: ContentSide, enabled: Schema.Boolean })),
	},
	success: ContentMessage,
	mode: 'queue',
	group: ['path'],
	optimistic: ({ path, sides, ...at }) =>
		onServer(at, [path], (file) =>
			sides.reduce(
				(file, { side, enabled }) =>
					file.server === undefined
						? file
						: side === 'player'
							? { ...file, server: { ...file.server, disabled_player: !enabled } }
							: { ...file, server: { ...file.server, disabled_server: !enabled } },
				file,
			),
		),
	invalidates: ({ where, instanceId }) => [LinkedModpackContent.entry({ where, instanceId })],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, path, sides }) =>
					onEngine(where, (engine) =>
						Effect.forEach(
							sides,
							(change) => engine.SetSide({ instanceId, projectPath: path, ...change }),
							{ discard: true },
						),
					).pipe(
						Effect.matchCause({
							onSuccess: () => ContentMessage.FinishedChange({ paths: [path] }),
							onFailure: (cause) =>
								ContentMessage.FailedSides({ path, reason: causeMessage(cause) }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Asks Modrinth for newer versions of every file, which the list's watch then shows. */
export class RefreshUpdates extends Command.Service<RefreshUpdates>()('content/RefreshUpdates', {
	args: At,
	success: ContentMessage,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId }) =>
					onEngine(where, (engine) => engine.RefreshContentUpdates({ instanceId })).pipe(
						Effect.matchCause({
							onSuccess: () => ContentMessage.FinishedChange({ paths: [] }),
							onFailure: (cause) =>
								ContentMessage.FailedChange({
									paths: [],
									failed: [],
									change: null,
									reason: causeMessage(cause),
								}),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Reads the content and its linked modpack again. */
export class RetryContent extends Command.Service<RetryContent>()('content/RetryContent', {
	args: At,
	success: ContentMessage,
	invalidates: (at) => [InstanceContent.entry(at), LinkedModpack.entry(at)],
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() => Effect.succeed(ContentMessage.Ignored())),
	)
}

/** Modrinth's version of `file`, found by its hash. */
const versionOf = Effect.fn('versionOf')(function* (modrinth: Modrinth['Service'], file: File) {
	const bytes = yield* Effect.promise(() => file.arrayBuffer())
	const digest = yield* Effect.promise(() => crypto.subtle.digest('SHA-1', bytes))
	return yield* modrinth.api.versions.getVersionFromHash({
		params: { hash: Hex.encode(new Uint8Array(digest)) },
		query: { algorithm: 'sha1' },
	})
})

/** The title of the project Modrinth has `file` in, else the file's name. */
const titleOf = (modrinth: Modrinth['Service'], file: File) =>
	versionOf(modrinth, file).pipe(
		Effect.flatMap(({ projectId }) => modrinth.getProject(projectId)),
		Effect.map(({ title }) => title),
		Effect.catchCause(() => Effect.succeed(file.name)),
	)

/** Whether Modrinth knows `file`. When it can't say, the file counts as known. */
const isKnown = Effect.fn('isKnown')(
	function* (modrinth: Modrinth['Service'], file: File) {
		yield* versionOf(modrinth, file)
		return true
	},
	Effect.catchTags({ HashNotFound: () => Effect.succeed(false) }),
	Effect.catchCause(() => Effect.succeed(true)),
)

/** Finds the picked files Modrinth doesn't know, unless the settings say not to warn about them. */
export class CheckFiles extends Command.Service<CheckFiles>()('content/CheckFiles', {
	args: { where: Where, sandbox: Schema.NullOr(SandboxMode), files: Files },
	success: ContentMessage,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Modrinth, Desktop]),
			([modrinth, desktop]) =>
				({ where, sandbox, files }) =>
					Effect.gen(function* () {
						const known = ContentMessage.CheckedFiles({ files, unknown: [], offerSandbox: false })
						const settings = yield* desktop.GetClientSettings()
						if (!settings.warnOnUnknownModpacks) return known
						const [unknown, rest] = yield* Effect.partition(files, (file) =>
							Effect.flatMap(isKnown(modrinth, file), (found) =>
								found ? Effect.succeed(file) : Effect.fail(file),
							),
						)
						return ContentMessage.CheckedFiles({
							files: rest,
							unknown,
							offerSandbox: where._tag === 'Local' && (yield* offersSandbox(desktop, sandbox)),
						})
					}).pipe(
						Effect.catch(({ message }) =>
							Effect.succeed(ContentMessage.FailedUpload({ reason: message })),
						),
					),
		),
	)
}

/** Stops the warning about files Modrinth doesn't know, here and wherever else the App gives it. */
export class StopWarning extends Command.Service<StopWarning>()('content/StopWarning', {
	args: {},
	success: ContentMessage,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.GetClientSettings().pipe(
					Effect.flatMap((settings) =>
						desktop.SetClientSettings({ settings: { ...settings, warnOnUnknownModpacks: false } }),
					),
					Effect.ignore,
					Effect.as(ContentMessage.Ignored()),
				),
		),
	)
}

/** Adds files the user picked, as content of the instance, with its sandbox turned on first if asked. */
export class UploadContent extends Command.Service<UploadContent>()('content/UploadContent', {
	args: { ...At, files: Files, sandbox: Schema.Boolean },
	success: ContentMessage,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([engines, Modrinth]),
			([context, modrinth]) =>
				({ where, instanceId, files, sandbox }) =>
					Effect.andThen(
						sandbox
							? Effect.flatMap(Engine, (engine) => enableSandbox(engine, instanceId))
							: Effect.void,
						onEngine(where, (engine) =>
							upload(
								engine,
								instanceId,
								'content',
								files.map((file) => ({ path: file.name, file })),
							),
						),
					).pipe(
						// Only an instance tells of the upload, by its projects' titles.
						Effect.andThen(
							where._tag === 'Core'
								? Effect.succeed([])
								: Effect.forEach(files, (file) => titleOf(modrinth, file), {
										concurrency: 'unbounded',
									}),
						),
						Effect.matchCause({
							onSuccess: (names) => ContentMessage.FinishedUpload({ names }),
							onFailure: (cause) => ContentMessage.FailedUpload({ reason: causeMessage(cause) }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Opens the instance's folder in the system's file manager, with `path` picked. */
export class ShowFile extends Command.Service<ShowFile>()('content/ShowFile', {
	args: { instanceId: Schema.String, path: Schema.String },
	success: ContentMessage,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.all([Desktop, Opener.Opener]),
			([desktop, opener]) =>
				({ instanceId, path }) =>
					desktop.GetInstancePath({ instanceId }).pipe(
						Effect.flatMap((folder) => opener.revealItemInDir(`${folder}/${path}`)),
						Effect.as(ContentMessage.Ignored()),
						Effect.catchCause((cause) =>
							Effect.succeed(
								ContentMessage.FailedChange({
									paths: [],
									failed: [],
									change: null,
									reason: causeMessage(cause),
								}),
							),
						),
					),
		),
	)
}

/** Copies a project's Modrinth link. */
export const CopyLink = Command.make(
	'content/CopyLink',
	{ args: { url: Schema.String } },
	({ url }) =>
		Effect.promise(() => navigator.clipboard.writeText(url)).pipe(
			Effect.as(ContentMessage.Ignored()),
		),
)

export class GroupChangeFailed extends Schema.TaggedError<GroupChangeFailed>()(
	'GroupChangeFailed',
	{
		/** For the user. */
		reason: Schema.String,
	},
) {}

/** Changes the groups, answering a new one. It shows at once, and goes back if the engine refuses. */
export class ChangeContentGroups extends Command.Service<ChangeContentGroups>()(
	'content/ChangeContentGroups',
	{
		args: { ...At, change: GroupChange },
		success: Schema.NullOr(ContentGroup),
		error: GroupChangeFailed,
		mode: 'queue',
		optimistic: ({ where, instanceId, change }) => [
			ContentGroups.patch({ where, instanceId }, (groups) => applyGroupChange(groups, change)),
		],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, change }) =>
					onEngine(where, (engine) =>
						Effect.gen(function* () {
							switch (change._tag) {
								case 'Create':
									return yield* engine.CreateContentGroup({
										instanceId,
										projectType: change.projectType,
										name: change.name,
										itemKeys: change.itemKeys,
									})
								case 'Rename':
									yield* engine.RenameContentGroup({
										instanceId,
										groupId: change.groupId,
										name: change.name,
									})
									return null
								case 'Delete':
									yield* engine.DeleteContentGroup({ instanceId, groupId: change.groupId })
									return null
								case 'Order':
									yield* engine.OrderContentGroups({
										instanceId,
										projectType: change.projectType,
										groupIds: change.groupIds,
									})
									return null
								case 'Move':
									yield* engine.SetContentGroup({
										instanceId,
										projectType: change.projectType,
										itemKeys: change.itemKeys,
										groupId: change.groupId,
									})
									return null
							}
						}),
					).pipe(
						Effect.catchCause((cause) =>
							Effect.fail(new GroupChangeFailed({ reason: causeMessage(cause) })),
						),
						Effect.provideContext(context),
					),
		),
	)
}

/** Moves to another tab's address, in place of this one so Back leaves the page. */
export class ShowTab extends Command.Service<ShowTab>()('content/ShowTab', {
	args: { href: Schema.String },
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Router.Router,
			(router) =>
				({ href }) =>
					router.navigate(href, { replace: true }).pipe(Effect.asVoid),
		),
	)
}
