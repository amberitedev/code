import { ContentGroups } from '@amberite/client-runtime/queries/content/ContentGroups'
import { ContentGroup, ContentSide } from '@amberite/contracts/engine'
import { Where } from '@amberite/client-runtime/instances'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { Command, Router } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'
import { applyGroupChange, GroupChange } from './content-groups.ts'
import { engines, onEngine } from './engineCall.ts'
import { ContentChange, ContentMessage } from './message.ts'
import { tryEach } from './tryEach.ts'
import { upload } from './upload.ts'

const At = { where: Where, instanceId: Schema.String }

/**
 * Changes files of the list, one after another; the list's watch shows each as it lands. One that
 * fails leaves the rest to go.
 */
export class ChangeContent extends Command.Service<ChangeContent>()('content/ChangeContent', {
	args: { ...At, paths: Schema.Array(Schema.String), change: ContentChange },
	success: ContentMessage,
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
									case 'update':
										return yield* engine.UpdateProject(file)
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
							return error?._tag === 'FileBusy'
								? ContentMessage.FileInUse({ paths, failed, path: error.path })
								: ContentMessage.FailedChange({
										paths,
										failed,
										reason: causeMessage(first.cause),
									})
						}),
						Effect.catchCause((cause) =>
							Effect.succeed(
								ContentMessage.FailedChange({
									paths,
									failed: paths,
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
									reason: causeMessage(cause),
								}),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/** Adds files the user picked or dropped, as content of the instance. */
export class UploadContent extends Command.Service<UploadContent>()('content/UploadContent', {
	args: { ...At, files: Schema.Array(Schema.instanceOf(File)) },
	success: ContentMessage,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, files }) =>
					onEngine(where, (engine) =>
						upload(
							engine,
							instanceId,
							'content',
							files.map((file) => ({ path: file.name, file })),
						),
					).pipe(
						Effect.matchCause({
							onSuccess: () => ContentMessage.FinishedUpload({ count: files.length }),
							onFailure: (cause) => ContentMessage.FailedUpload({ reason: causeMessage(cause) }),
						}),
						Effect.provideContext(context),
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
