import type { ActiveOperation, Backup, BackupOperation } from '@amberite/contracts/core'
import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { dangerous, ServerBackups } from '@amberite/client-runtime/servers'
import { Admonition } from '@amberite/effect-ui/components/base/Admonition'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { EmptyState } from '@amberite/effect-ui/components/base/EmptyState'
import { Input } from '@amberite/effect-ui/components/base/inputs/Input'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { DownloadFromCore, Transfer } from '../files.ts'
import { answer } from '../servers.ts'

/** A step the person confirms before it runs: both lose what the server has now. */
const Confirming = Schema.NullOr(
	Schema.Struct({ backupId: Schema.String, action: Schema.Literals(['restore', 'delete']) }),
)

const Message = UiSchema.TaggedEnum({
	UpdatedName: { name: Schema.String },
	SubmittedBackup: {},
	ClickedRestore: { backupId: Schema.String },
	ClickedDelete: { backupId: Schema.String },
	ClickedCancel: {},
	ClickedConfirm: {},
	ClickedStep: { step: Schema.suspend(() => Step) },
	ClickedDownload: { backupId: Schema.String, name: Schema.String },
	Downloaded: { transfer: Transfer },
	Succeeded: {},
	Failed: { title: Schema.String, message: Schema.String },
})

const target = { coreId: Schema.String, serverId: Schema.String }

const match = (title: string) =>
	answer(
		() => Message.Succeeded(),
		(message) => Message.Failed({ title, message }),
	)

export class CreateServerBackup extends Command.Service<CreateServerBackup>()(
	'servers/CreateBackup',
	{
		args: { ...target, name: Schema.String },
		success: Message,
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, name }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) => core.CreateBackup({ serverId, name })),
					).pipe(match('Could not back up the server')),
		),
	)
}

export class ChangeServerBackup extends Command.Service<ChangeServerBackup>()(
	'servers/ChangeBackup',
	{
		args: { ...target, backupId: Schema.String, action: Schema.Literals(['restore', 'delete']) },
		success: Message,
	},
) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const backend = yield* Backend
			return ({ coreId, serverId, backupId, action }) =>
				Effect.scoped(
					Effect.gen(function* () {
						const core = yield* cores.client(coreId)
						const options = yield* dangerous(coreId)
						return action === 'restore'
							? yield* core.RestoreBackup({ serverId, backupId }, options)
							: yield* core.DeleteBackups({ serverId, backupIds: [backupId] }, options)
					}),
				).pipe(
					Effect.provideService(Backend, backend),
					match(
						action === 'restore' ? 'Could not restore the backup' : 'Could not delete the backup',
					),
				)
		}),
	)
}

/** Retry a failed backup, dismiss an operation that failed, or drop a queued one. */
const Step = Schema.Union([
	Schema.TaggedStruct('Retry', { backupId: Schema.String }),
	Schema.TaggedStruct('Dismiss', { operationId: Schema.Int }),
	Schema.TaggedStruct('Cancel', { operationId: Schema.Int }),
])

export class StepServerBackup extends Command.Service<StepServerBackup>()('servers/StepBackup', {
	args: { ...target, step: Step },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, serverId, step }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) =>
							step._tag === 'Retry'
								? core.RetryBackup({ serverId, backupId: step.backupId })
								: step._tag === 'Dismiss'
									? core.AckOperation({ serverId, operationId: step.operationId })
									: core.CancelOperation({ serverId, operationId: step.operationId }),
						),
					).pipe(
						match(
							step._tag === 'Retry'
								? 'Could not retry the backup'
								: step._tag === 'Cancel'
									? 'Could not cancel'
									: 'Could not dismiss that',
						),
					),
		),
	)
}

const doing = (type: ActiveOperation['operationType']) =>
	type === 'create' ? 'Backing up' : 'Restoring'

/** What failed and nobody dismissed yet, newest first. */
const failures = (backups: ReadonlyArray<Backup>) =>
	backups.flatMap((backup) =>
		backup.history
			.filter(
				(operation: BackupOperation) => operation.shouldPrompt && operation.state === 'failed',
			)
			.map((operation) => ({ backup, operation })),
	)

const STATUS: Record<Backup['status'], string> = {
	pending: 'Queued',
	inProgress: 'Backing up',
	error: 'Failed',
	done: '',
}

const size = (bytes: number | null) =>
	bytes === null ? '' : `${(bytes / 1024 ** 2).toFixed(bytes < 1024 ** 3 ? 0 : 1)} MB`

/** A server's backups, live: make one, restore one over the stopped server, or delete one. */
export const Backups = Html.component({
	name: 'Backups',
	props: Schema.Struct({ ...target, running: Schema.Boolean }),
	model: Schema.Struct({ name: Schema.String, confirming: Confirming }),
	message: Message,
	queries: {
		backups: {
			query: ServerBackups,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.serverId }),
		},
	},
})
	.make({
		init: () => ({ name: '', confirming: null }),
		update: {
			UpdatedName: ($, { name }) => $.evolve({ name }),
			SubmittedBackup: ($) =>
				$.evolve({ name: '' }).run(
					CreateServerBackup.make({
						coreId: $.props.coreId,
						serverId: $.props.serverId,
						name: $.model.name.trim() || 'Manual backup',
					}),
				),
			ClickedRestore: ($, { backupId }) =>
				$.evolve({ confirming: { backupId, action: 'restore' } }),
			ClickedDelete: ($, { backupId }) => $.evolve({ confirming: { backupId, action: 'delete' } }),
			ClickedCancel: ($) => $.evolve({ confirming: null }),
			ClickedConfirm: ($) =>
				$.model.confirming === null
					? $.model
					: $.evolve({ confirming: null }).run(
							ChangeServerBackup.make({
								coreId: $.props.coreId,
								serverId: $.props.serverId,
								...$.model.confirming,
							}),
						),
			ClickedStep: ($, { step }) =>
				$.run(StepServerBackup.make({ coreId: $.props.coreId, serverId: $.props.serverId, step })),
			ClickedDownload: ($, { backupId, name }) =>
				$.run(
					DownloadFromCore.make({
						coreId: $.props.coreId,
						file: { _tag: 'Backup', serverId: $.props.serverId, backupId },
						name,
						extension: 'zip',
					}).pipe(Command.map((transfer) => Message.Downloaded({ transfer }))),
				),
			Downloaded: ($, { transfer }) =>
				transfer._tag === 'Failed'
					? $.send(
							Notifications,
							NotificationChange.Added({
								notification: {
									title: 'Could not download the backup',
									text: transfer.message,
									type: 'error',
								},
							}),
						)
					: $.model,
			Succeeded: ($) => $.model,
			Failed: ($, { title, message }) =>
				$.send(
					Notifications,
					NotificationChange.Added({ notification: { title, text: message, type: 'error' } }),
				),
		},
		view: (h, model) =>
			h.div.class('flex flex-col gap-4').children(
				h.h2.class('m-0 text-2xl font-semibold text-contrast').children('Backups'),
				h.form
					.class('flex gap-2')
					.on('submit', Message.SubmittedBackup())
					.children(
						h.div.class('grow').children(
							Input(h, {
								key: 'name',
								value: model.name,
								placeholder: 'Backup name',
								maxlength: 64,
								onInput: (value) => Message.UpdatedName({ name: String(value ?? '') }),
							}),
						),
						Button(h, {
							type: 'colored',
							color: 'brand',
							nativeType: 'submit',
							loading: h.isRunning(CreateServerBackup),
						}).children('Back up now'),
					),
				AsyncResult.match(h.queries.backups, {
					onInitial: () => null,
					onFailure: () =>
						EmptyState(h, {
							type: 'no-connection',
							heading: "Can't reach this server's backups",
							description: 'Check that your Core is running, then try again.',
						}),
					onSuccess: ({ value }) => {
						const names = new Map(value.backups.map((backup) => [backup.id, backup.name]))
						return h.div.class('flex flex-col gap-4').children(
							value.activeOperations.map((operation) =>
								Admonition(h, {
									type: 'info',
									header: `${doing(operation.operationType)} ${names.get(operation.backupId) ?? 'a backup'}`,
									body:
										operation.startedAt === null
											? 'Queued'
											: `${Math.round((operation.progress ?? 0) * 100)}%`,
									progress: operation.progress ?? undefined,
									...(operation.startedAt === null && {
										actions: [
											Button(h, {})
												.on(
													'click',
													Message.ClickedStep({
														step: { _tag: 'Cancel', operationId: operation.operationId },
													}),
												)
												.children('Cancel'),
										],
									}),
								}).key(`operation-${operation.operationId}`),
							),
							failures(value.backups).map(({ backup, operation }) =>
								Admonition(h, {
									type: 'critical',
									header:
										operation.operationType === 'create'
											? `Backing up ${backup.name} failed`
											: `Restoring ${backup.name} failed`,
									body: operation.error ?? '',
									dismissible: true,
									onDismiss: Message.ClickedStep({
										step: { _tag: 'Dismiss', operationId: operation.operationId },
									}),
								}).key(`failed-${operation.operationId}`),
							),
							value.backups.length === 0
								? EmptyState(h, {
										type: 'no-documents',
										heading: 'No backups yet',
										description: 'A backup keeps a copy of the world you can go back to.',
									})
								: h.ul.class('m-0 flex list-none flex-col gap-2 p-0').children(
										value.backups.map((backup) => {
											const confirming =
												model.confirming?.backupId === backup.id ? model.confirming.action : null
											return h.li
												.key(backup.id)
												.class('flex items-center gap-4 rounded-2xl bg-bg-raised p-4')
												.children(
													h.div.class('flex min-w-0 grow flex-col gap-1').children(
														h.span
															.class('truncate font-semibold text-contrast')
															.children(backup.name),
														h.span.class('text-sm text-secondary').children(
															[
																DateTime.formatLocal(backup.createdAt, {
																	dateStyle: 'medium',
																	timeStyle: 'short',
																}),
																size(backup.size),
																backup.automated ? 'Automatic' : '',
																STATUS[backup.status],
															]
																.filter(Boolean)
																.join(' · '),
														),
													),
													confirming === null
														? h.div.class('flex shrink-0 gap-2').children(
																backup.status === 'done' &&
																	Button(h, {
																		loading: h.isRunning(DownloadFromCore),
																	})
																		.on(
																			'click',
																			Message.ClickedDownload({
																				backupId: backup.id,
																				name: backup.name,
																			}),
																		)
																		.children('Download'),
																backup.status === 'error' &&
																	Button(h, {})
																		.on(
																			'click',
																			Message.ClickedStep({
																				step: { _tag: 'Retry', backupId: backup.id },
																			}),
																		)
																		.children('Retry'),
																Button(h, {
																	disabled: h.props.running || backup.status !== 'done',
																})
																	.attr(
																		'title',
																		h.props.running
																			? 'Stop the server to restore a backup'
																			: undefined,
																	)
																	.on('click', Message.ClickedRestore({ backupId: backup.id }))
																	.children('Restore'),
																Button(h, { type: 'outlined', color: 'red' })
																	.on('click', Message.ClickedDelete({ backupId: backup.id }))
																	.children('Delete'),
															)
														: h.div.class('flex shrink-0 items-center gap-2').children(
																h.span
																	.class('text-sm text-secondary')
																	.children(
																		confirming === 'restore'
																			? 'Replace the world with this backup?'
																			: 'Delete this backup for good?',
																	),
																Button(h, {})
																	.on('click', Message.ClickedCancel())
																	.children('Cancel'),
																Button(h, { type: 'colored', color: 'red' })
																	.on('click', Message.ClickedConfirm())
																	.children(confirming === 'restore' ? 'Restore' : 'Delete'),
															),
												)
										}),
									),
						)
					},
				}),
			),
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				ServerBackups.layer,
				CreateServerBackup.layer,
				ChangeServerBackup.layer,
				StepServerBackup.layer,
				DownloadFromCore.layer,
			),
		),
	)
