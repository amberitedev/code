import { Engine } from '@amberite/client-runtime/engine'
import { Modrinth } from '@amberite/client-runtime/modrinth'
import { uuidV4Unsafe } from 'effect/crypto/SecureRandom'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command } from 'effect/ui'

/** The project a version link's version belongs to, so its page can offer the install. */
export class FindVersionProject extends Command.Service<FindVersionProject>()(
	'shell/FindVersionProject',
	{ args: { versionId: Schema.String }, success: Schema.String, error: Schema.String },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Modrinth,
			(modrinth) =>
				({ versionId }) =>
					modrinth.api.versions.getVersion({ params: { id: versionId } }).pipe(
						Effect.map(({ projectId }) => projectId),
						Effect.mapError((error) => error.message),
					),
		),
	)
}

/** Starts a new instance from an opened `.mrpack` file, which the download manager follows. */
export class InstallModpackFile extends Command.Service<InstallModpackFile>()(
	'shell/InstallModpackFile',
	{ args: { path: Schema.String }, error: Schema.String },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ path }) =>
					engine
						.CreateModpackInstanceDiscard({
							instanceId: `local:${uuidV4Unsafe()}`,
							location: { _tag: 'FromFile', path },
						})
						.pipe(Effect.mapError((error) => error.message)),
		),
	)
}
