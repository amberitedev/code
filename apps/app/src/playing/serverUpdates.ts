import { PackLocation } from '@amberite/contracts/engine'
import * as Context from 'effect/Context'
import * as Layer from 'effect/Layer'
import * as Queue from 'effect/Queue'
import * as Schema from 'effect/Schema'

/** What an instance needed before it could join the server of its server project. */
export const ServerUpdate = Schema.TaggedUnion({
	/** The server runs another version of its modpack, which the user is asked to move to. */
	Modpack: {
		instanceId: Schema.String,
		serverProjectId: Schema.String,
		/** The modpack version the instance has. */
		from: Schema.String,
		to: PackLocation.cases.FromVersionId,
	},
	/** The instance moved to the Minecraft version the server runs. */
	Updated: { instanceId: Schema.String, projectId: Schema.String, name: Schema.String },
})
export type ServerUpdate = typeof ServerUpdate.Type

/** Takes what `JoinServerProject` found to `AppPopups`, which outlives the page that asked. */
export class ServerUpdates extends Context.Service<ServerUpdates, Queue.Queue<ServerUpdate>>()(
	'@amberite/app/playing/serverUpdates',
) {
	static readonly layer = Layer.effect(this, Queue.unbounded<ServerUpdate>())
}
