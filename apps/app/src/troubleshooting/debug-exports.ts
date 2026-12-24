import { Desktop } from '@amberite/client-runtime/desktop'
import { DebugExportProgress } from '@amberite/contracts/host'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { Dialog, Opener } from '@rsfx/platform-tauri'
import * as Clock from 'effect/Clock'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { SecureRandom } from 'effect/crypto'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import { troubleshootingMessages } from './messages.ts'

/** The instance an export is about, as its row in the task list names it. */
export const ExportedInstance = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	iconPath: Schema.NullOr(Schema.String),
})
export type ExportedInstance = typeof ExportedInstance.Type

export const DebugExport = Schema.Struct({
	id: Schema.String,
	path: Schema.String,
	/** Null exports the App's own debug info. */
	instance: Schema.NullOr(ExportedInstance),
	state: Schema.TaggedUnion({
		/** `progress` is null until the host reports any. */
		Running: { progress: Schema.NullOr(DebugExportProgress) },
		Succeeded: { finishedAt: Schema.Number },
		Failed: { error: Schema.String },
	}),
})
export type DebugExport = typeof DebugExport.Type

const DebugExportsValue = Schema.Struct({
	exports: Schema.Array(DebugExport),
	/** What a save dialog is open for: an instance's id, or null for the App. */
	choosing: Schema.Array(Schema.NullOr(Schema.String)),
})
type DebugExportsValue = typeof DebugExportsValue.Type

const DebugExportsMessage = UiSchema.TaggedEnum({
	Requested: { instance: Schema.NullOr(ExportedInstance) },
	Canceled: { id: Schema.String },
	Dismissed: { id: Schema.String },
	ClearedSaved: {},
	Revealed: { id: Schema.String },
	Chose: {
		instance: Schema.NullOr(ExportedInstance),
		file: Schema.NullOr(Schema.Struct({ id: Schema.String, path: Schema.String })),
	},
	Progressed: { id: Schema.String, progress: DebugExportProgress },
	Finished: { id: Schema.String, at: Schema.Number },
	Failed: { id: Schema.String, error: Schema.String },
	FailedReveal: { error: Schema.String },
	Done: {},
})

const receives = ['Requested', 'Canceled', 'Dismissed', 'ClearedSaved', 'Revealed'] as const

/**
 * The debug info exports, which outlive the dialog that starts them: anything in the App starts
 * one with `$.send(DebugExports, RequestedDebugExport({ instance }))`.
 */
export const DebugExports = Component.sharedKey({
	name: 'DebugExports',
	schema: DebugExportsValue,
	message: DebugExportsMessage,
	receives,
})
export const {
	Requested: RequestedDebugExport,
	Canceled: CanceledDebugExport,
	Dismissed: DismissedDebugExport,
	ClearedSaved: ClearedSavedDebugExports,
	Revealed: RevealedDebugExport,
} = DebugExportsMessage

/** Whether an export of this instance, or of the App for null, is running or being placed. */
export const isExporting = (value: DebugExportsValue, instanceId: string | null) =>
	value.choosing.includes(instanceId) ||
	value.exports.some(
		({ state, instance }) => state._tag === 'Running' && (instance?.id ?? null) === instanceId,
	)

/** The host writes a finished zip into place in one step, which a cancel could no longer undo. */
export const canCancel = ({ state }: DebugExport) =>
	state._tag === 'Running' && state.progress !== null && state.progress.stage !== 'finishing'

const slug = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')

/** Asks where to save the zip. Answers null when the user backs out. */
export class ChooseExportFile extends Command.Service<ChooseExportFile>()(
	'troubleshooting/ChooseExportFile',
	{
		args: { title: Schema.String, instanceName: Schema.NullOr(Schema.String) },
		success: Schema.NullOr(Schema.Struct({ id: Schema.String, path: Schema.String })),
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(Dialog.Dialog, (dialog) =>
			Effect.fn('ChooseExportFile')(function* ({ title, instanceName }) {
				const time = DateTime.formatIso(yield* DateTime.now).replace(/[:.]/g, '-')
				const name = [slug(instanceName ?? ''), time].filter((part) => part !== '').join('-')
				const path = yield* dialog.save({
					title,
					defaultPath: `amberite-debug-${name}.zip`,
					filters: [{ name: 'ZIP', extensions: ['zip'] }],
				})
				return path === undefined ? null : { id: SecureRandom.uuidV4Unsafe(), path }
			}),
		),
	)
}

/** Shows the saved zip in its folder. */
export class RevealExport extends Command.Service<RevealExport>()('troubleshooting/RevealExport', {
	args: { path: Schema.String },
	error: Schema.String,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Opener.Opener,
			(opener) =>
				({ path }) =>
					opener.revealItemInDir(path).pipe(Effect.mapError(({ message }) => message)),
		),
	)
}

/** One export, start to end. Interrupting it cancels the export and leaves no file. */
const runExport = (id: string, path: string, instanceId: string | null) =>
	Stream.unwrap(
		Effect.map(Desktop, (desktop) => desktop.ExportDebugInfo({ path, instanceId })),
	).pipe(
		Stream.map((progress) => DebugExportsMessage.Progressed({ id, progress })),
		Stream.concat(
			Stream.fromEffect(
				Effect.map(Clock.currentTimeMillis, (at) => DebugExportsMessage.Finished({ id, at })),
			),
		),
		Stream.catchCause((cause) =>
			Stream.make(DebugExportsMessage.Failed({ id, error: causeMessage(cause) })),
		),
	)

const inState = (
	exports: ReadonlyArray<DebugExport>,
	id: string,
	state: DebugExport['state'],
): ReadonlyArray<DebugExport> => exports.map((each) => (each.id === id ? { ...each, state } : each))

/** Runs the debug info exports for everything `view` draws. It adds no element. */
export const ProvideDebugExports = Html.component({
	name: 'DebugExports',
	model: DebugExportsValue,
	message: DebugExportsMessage,
	reads: { intl: I18n },
	shares: {
		key: DebugExports,
		value: ({ model }) => model,
		schema: DebugExportsValue,
		receives,
	},
}).make({
	init: () => ({ exports: [], choosing: [] }),
	subscriptions: ({ model }) =>
		model.exports.map(
			({ id, path, instance, state }) =>
				state._tag === 'Running' &&
				Subscription.make('export', [id, path, instance?.id ?? null], ([id, path, instanceId]) =>
					runExport(id, path, instanceId),
				),
		),
	update: {
		Requested: ($, { instance }) => {
			const instanceId = instance?.id ?? null
			if (isExporting($.model, instanceId)) return $.model
			return $.evolve({ choosing: [...$.model.choosing, instanceId] }).run(
				ChooseExportFile.make({
					title: $.reads.intl.formatMessage(troubleshootingMessages.exportDebugInfo),
					instanceName: instance?.name ?? null,
				}).pipe(Command.map((file) => DebugExportsMessage.Chose({ instance, file }))),
			)
		},
		Chose: ($, { instance, file }) =>
			$.evolve({
				choosing: $.model.choosing.filter((id) => id !== (instance?.id ?? null)),
				exports:
					file === null
						? $.model.exports
						: [
								...$.model.exports,
								{ ...file, instance, state: { _tag: 'Running' as const, progress: null } },
							],
			}),
		Progressed: ($, { id, progress }) =>
			$.evolve({ exports: inState($.model.exports, id, { _tag: 'Running', progress }) }),
		Finished: ($, { id, at }) =>
			$.evolve({ exports: inState($.model.exports, id, { _tag: 'Succeeded', finishedAt: at }) }),
		Failed: ($, { id, error }) =>
			$.evolve({ exports: inState($.model.exports, id, { _tag: 'Failed', error }) }).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(troubleshootingMessages.exportFailed),
						text: error,
						type: 'error',
					},
				}),
			),
		Canceled: ($, { id }) =>
			$.evolve({ exports: $.model.exports.filter((each) => each.id !== id || !canCancel(each)) }),
		Dismissed: ($, { id }) =>
			$.evolve({
				exports: $.model.exports.filter((each) => each.id !== id || each.state._tag === 'Running'),
			}),
		ClearedSaved: ($) =>
			$.evolve({ exports: $.model.exports.filter(({ state }) => state._tag !== 'Succeeded') }),
		Revealed: ($, { id }) => {
			const saved = $.model.exports.find((each) => each.id === id)
			return saved?.state._tag !== 'Succeeded'
				? $.model
				: $.run(
						RevealExport.make({ path: saved.path }).pipe(
							Command.match({
								onSuccess: () => DebugExportsMessage.Done(),
								onFailure: (error) => DebugExportsMessage.FailedReveal({ error }),
							}),
						),
					)
		},
		FailedReveal: ($, { error }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(troubleshootingMessages.revealFailed),
						text: error,
						type: 'error',
					},
				}),
			),
		Done: ($) => $.model,
	},
	parts: () => ({}),
})

/** What `ProvideDebugExports` runs, for whoever mounts it to provide. */
export const DebugExportsLayer = Layer.mergeAll(ChooseExportFile.layer, RevealExport.layer)
