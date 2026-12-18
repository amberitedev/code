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
import { engineAt, Where } from '../../instances.ts'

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
	{ args: At, success: Schema.Array(ContentRow), error: ContentReadError },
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

/** The tag of every read of the linked modpack, which unlinking or updating it invalidates. */
export const LinkedModpackTag = Query.Tag('content/linked-modpack')

/** The modpack an instance follows, `null` when it follows none. */
export class LinkedModpack extends Query.Service<LinkedModpack>()('content/LinkedModpack', {
	args: At,
	success: Schema.NullOr(LinkedModpackInfo),
	error: Schema.Union([...ContentReadError.members, ProjectNotFound, ModrinthUnavailable]),
	staleTime: '1 minute',
	tags: [LinkedModpackTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where, instanceId }) =>
					Effect.scoped(
						Effect.flatMap(engineAt(where), (engine) => engine.GetLinkedModpack({ instanceId })),
					).pipe(Effect.provideContext(context)),
		),
	)
}

/** The files the linked modpack provides. */
export class LinkedModpackContent extends Query.Service<LinkedModpackContent>()(
	'content/LinkedModpackContent',
	{
		args: At,
		success: Schema.Array(ContentItem),
		error: ContentReadError,
		staleTime: '1 minute',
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

/** One instance, for the pages that install to it. */
export class InstanceInfo extends Query.Service<InstanceInfo>()('content/InstanceInfo', {
	args: At,
	success: Instance,
	error: ContentReadError,
	staleTime: '1 minute',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Effect.context<Engine | Cores>(),
			(context) =>
				({ where, instanceId }) =>
					Effect.scoped(
						Effect.flatMap(engineAt(where), (engine) => engine.GetInstance({ id: instanceId })),
					).pipe(Effect.provideContext(context)),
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
