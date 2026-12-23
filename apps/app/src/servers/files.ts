import { CoreFile } from '@amberite/contracts/desktop-cores'
import { Desktop } from '@amberite/client-runtime/desktop'
import { Session } from '@amberite/client-runtime/session'
import { Dialog } from '@rsfx/platform-tauri/Dialog'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as SubscriptionRef from 'effect/SubscriptionRef'
import { Command } from 'effect/ui'

import { causeMessage } from '../causeMessage.ts'

/** How a transfer ended: done, cancelled at the file picker, or failed with words to show. */
export const Transfer = Schema.TaggedUnion({
	Done: {},
	Cancelled: {},
	Failed: { message: Schema.String },
})
export type Transfer = typeof Transfer.Type

const signedInAccount = Effect.flatMap(Session, ({ signedIn }) =>
	Effect.flatMap(SubscriptionRef.get(signedIn), (account) =>
		account === null
			? Effect.die(new Error('Sign in to reach your Cores.'))
			: Effect.succeed(account.userId),
	),
)

const ended = Effect.matchCause({
	onSuccess: (transfer: Transfer) => transfer,
	onFailure: (cause: Cause.Cause<unknown>) =>
		Transfer.cases.Failed.make({ message: causeMessage(cause) }),
})

/** Saves a Core's file where the person picks, `name.extension` to start with. */
export class DownloadFromCore extends Command.Service<DownloadFromCore>()(
	'servers/DownloadFromCore',
	{
		args: {
			coreId: Schema.String,
			file: CoreFile,
			name: Schema.String,
			extension: Schema.String,
		},
		success: Transfer,
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const dialog = yield* Dialog
			const desktop = yield* Desktop
			const session = yield* Session
			return ({ coreId, file, name, extension }) =>
				Effect.gen(function* () {
					const path = yield* dialog.save({
						title: `Save ${name}`,
						defaultPath: `${name}.${extension}`,
						filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
					})
					if (path === undefined) return Transfer.cases.Cancelled.make({})
					const account = yield* signedInAccount
					yield* desktop.DownloadCoreFile({ coreId, account, file, path })
					return Transfer.cases.Done.make({})
				}).pipe(Effect.provideService(Session, session), ended)
		}),
	)
}

/** Starts installing the `.mrpack` at `path` on a Core's stopped server. */
export const uploadModpack = Effect.fn('uploadModpack')(function* (
	desktop: Desktop['Service'],
	session: Session['Service'],
	upload: { readonly coreId: string; readonly serverId: string; readonly path: string },
) {
	const account = yield* signedInAccount.pipe(Effect.provideService(Session, session))
	yield* desktop.UploadModpackToCore({ ...upload, account })
})

/** Installs a `.mrpack` the person picks on a Core's stopped server. */
export class InstallModpackOnCore extends Command.Service<InstallModpackOnCore>()(
	'servers/InstallModpackOnCore',
	{
		args: { coreId: Schema.String, serverId: Schema.String },
		success: Transfer,
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const dialog = yield* Dialog
			const desktop = yield* Desktop
			const session = yield* Session
			return ({ coreId, serverId }) =>
				Effect.gen(function* () {
					const path = yield* dialog.openFile({
						title: 'Install a modpack',
						filters: [{ name: 'Modrinth modpack', extensions: ['mrpack'] }],
					})
					if (path === undefined) return Transfer.cases.Cancelled.make({})
					yield* uploadModpack(desktop, session, { coreId, serverId, path })
					return Transfer.cases.Done.make({})
				}).pipe(ended)
		}),
	)
}
