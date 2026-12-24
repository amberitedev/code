import {
	ContentItem,
	Instance,
	InstanceInstallCandidate,
	InstanceInstallTarget,
	ProjectType,
	ContentRow,
	Forbidden,
	InstanceNotFound,
	LinkedModpackInfo,
	ModrinthUnavailable,
	SessionEnded,
} from '@amberite/contracts/engine'
import { ProjectNotFound } from '@amberite/contracts/modrinth'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { RpcClientError } from 'effect/rpc'
import { Query } from 'effect/ui'

import { Cores } from '../../core.ts'
import { Engine } from '../../engine.ts'
import { engineAt, feedKeys, Where } from '../../instances.ts'

/** What reading an instance's content can fail with. */
export const ContentReadError = Schema.Union([
	SessionEnded,
	Forbidden,
	InstanceNotFound,
	RpcClientError.RpcClientError,
])

/** An instance, wherever it lives. */
const At = { where: Where, instanceId: Schema.String }

/**
 * The content of an instance outside its linked modpack, whole, again after each change. Every
 * change the engine makes reaches it, so a write to the content needs no invalidation.
 */
export class InstanceContent extends Query.StreamService<InstanceContent>()(
	'content/InstanceContent',
	{
		args: At,
		reactivityKeys: ({ where }) => feedKeys(where),
		success: Schema.Array(ContentRow),
		error: ContentReadError,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where, instanceId }) =>
					Stream.unwrap(
						Effect.map(engineAt(where), (engine) => engine.WatchContent({ instanceId })),
					).pipe(Stream.provideContext(context)),
		),
	)
}

/** The tag of the linked modpack's files, which unlinking or updating it invalidates. */
export const LinkedModpackTag = Query.Tag('content/linked-modpack')

/**
 * The modpack an instance follows, `null` when it follows none, read again after each change to
 * the instance's content: an update or unlink that lands, or a Refresh that found an update.
 */
export class LinkedModpack extends Query.StreamService<LinkedModpack>()('content/LinkedModpack', {
	args: At,
	reactivityKeys: ({ where }) => feedKeys(where),
	success: Schema.NullOr(LinkedModpackInfo),
	error: Schema.Union([...ContentReadError.members, ProjectNotFound, ModrinthUnavailable]),
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where, instanceId }) =>
					Stream.unwrap(
						Effect.map(engineAt(where), (engine) =>
							engine
								.WatchContent({ instanceId })
								.pipe(
									Stream.switchMap(() =>
										Stream.fromEffect(engine.GetLinkedModpack({ instanceId })),
									),
								),
						),
					).pipe(Stream.provideContext(context)),
		),
	)
}

/** A file someone else's list names, such as a modpack's or a share's. */
export const ManagedContentItem = Schema.Struct({
	id: ContentItem.fields.id,
	file_name: ContentItem.fields.file_name,
	project_type: ContentItem.fields.project_type,
	enabled: ContentItem.fields.enabled,
	/** Null for a file Modrinth does not know. */
	project: Schema.NullOr(
		Schema.Struct({
			id: Schema.String,
			title: Schema.String,
			icon_url: Schema.NullOr(Schema.String),
		}),
	),
	version: Schema.NullOr(Schema.Struct({ id: Schema.String, version_number: Schema.String })),
	owner: ContentItem.fields.owner,
	embedded_metadata: ContentItem.fields.embedded_metadata,
})
export type ManagedContentItem = typeof ManagedContentItem.Type

/** The files the linked modpack provides. */
export class LinkedModpackContent extends Query.Service<LinkedModpackContent>()(
	'content/LinkedModpackContent',
	{
		args: At,
		success: Schema.Array(ContentItem),
		error: ContentReadError,
		// An install changes it, and can end while no page is there to see it.
		staleTime: '0 millis',
		tags: [LinkedModpackTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where, instanceId }) =>
					Effect.scoped(
						Effect.flatMap(engineAt(where), (engine) =>
							engine.ListLinkedModpackContent({ instanceId }),
						),
					).pipe(Effect.provideContext(context)),
		),
	)
}

/** One instance, again after each change; it fails once the instance is gone. */
export class InstanceInfo extends Query.StreamService<InstanceInfo>()('content/InstanceInfo', {
	args: At,
	reactivityKeys: ({ where }) => feedKeys(where),
	success: Instance,
	error: ContentReadError,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where, instanceId }) =>
					Stream.unwrap(Effect.map(engineAt(where), (engine) => engine.WatchInstances())).pipe(
						Stream.mapEffect((instances) => {
							const instance = instances.find(({ id }) => id === instanceId)
							return instance === undefined
								? Effect.fail(new InstanceNotFound({ instanceId }))
								: Effect.succeed(instance)
						}),
						Stream.provideContext(context),
					),
		),
	)
}

/** This machine's instances that could take a project, given the versions and loaders it supports. */
export class InstallCandidates extends Query.Service<InstallCandidates>()(
	'content/InstallCandidates',
	{
		args: {
			projectId: Schema.String,
			projectType: ProjectType,
			targets: Schema.Array(InstanceInstallTarget),
		},
		success: Schema.Array(InstanceInstallCandidate),
		error: Schema.Union([SessionEnded, Forbidden, RpcClientError.RpcClientError]),
		staleTime: '10 seconds',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Engine, (engine) => (args) => engine.ListInstallCandidates(args)),
	)
}
