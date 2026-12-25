import { Cores } from '@amberite/client-runtime/core'
import { ServerPlayers } from '@amberite/client-runtime/queries/serverPlayers'
import { PublishPreview } from '@amberite/client-runtime/queries/sharing'
import { ServerBackups, ServerInstalls } from '@amberite/client-runtime/servers'
import { type BackupsQueue, OperationState, OperationType, Server } from '@amberite/contracts/core'
import { WorkflowName, type WorkflowRun } from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { StackedAdmonitions } from '@amberite/ui/components/base/StackedAdmonitions'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckCircleIcon from '@modrinth/assets/icons/check-circle.svg?view'
import InfoIcon from '@modrinth/assets/icons/info.svg?view'
import LoaderCircleIcon from '@modrinth/assets/icons/loader-circle.svg?view'
import RotateCounterClockwiseIcon from '@modrinth/assets/icons/rotate-counter-clockwise.svg?view'
import TriangleAlertIcon from '@modrinth/assets/icons/triangle-alert.svg?view'
import UploadIcon from '@modrinth/assets/icons/upload.svg?view'
import * as DateTime from 'effect/DateTime'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import { AsyncResult } from 'effect/reactivity'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { PublishModal } from '../../sharing/components/PublishModal.ts'
import { answer, isUp } from '../servers.ts'
import { BackupStep, StepServerBackup } from '../stepBackup.ts'
import { isUnshared, unsharedQueries } from '../unshared.ts'
import { installHeader, InstallingText } from './InstallingBanner.ts'

const Message = UiSchema.TaggedEnum({
	ToggledStack: {},
	ClickedStep: { step: BackupStep },
	ClickedRetryInstall: { executionId: Schema.String, workflow: WorkflowName },
	ClickedDismissInstall: { executionId: Schema.String },
	/** Every one that ended, by its operation or its run. */
	ClickedDismissAll: {
		operationIds: Schema.Array(Schema.Int),
		executionIds: Schema.Array(Schema.String),
	},
	ToggledPush: { open: Schema.Boolean },
	Succeeded: {},
	Failed: { message: Schema.String },
})

const install = { coreId: Schema.String, executionId: Schema.String }

/** Stops an install and undoes what it did. */
export class CancelInstall extends Command.Service<CancelInstall>()('servers/CancelInstall', {
	args: install,
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, executionId }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) => core.CancelWorkflow({ executionId })),
					).pipe(
						answer(
							() => Message.Succeeded(),
							(message) => Message.Failed({ message }),
						),
					),
		),
	)
}

/** Runs a failed install's failed step again. */
export class RetryInstall extends Command.Service<RetryInstall>()('servers/RetryInstall', {
	args: { ...install, workflow: WorkflowName },
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Cores,
			(cores) =>
				({ coreId, executionId, workflow }) =>
					Effect.scoped(
						Effect.flatMap(cores.client(coreId), (core) =>
							core[`${workflow}Resume`]({ executionId }),
						),
					).pipe(
						answer(
							() => Message.Succeeded(),
							(message) => Message.Failed({ message }),
						),
					),
		),
	)
}

const messages = defineMessages({
	fallbackName: { id: 'servers.backups.admonition.fallback-name', defaultMessage: 'Your backup' },
	unpublished: {
		id: 'app.instance.admonitions.shared-instance.changes-header',
		defaultMessage: "Your changes haven't been shared yet",
	},
	unpublishedBody: {
		id: 'servers.play.unpublished-body',
		defaultMessage: 'Push an update to share your server’s content changes with players.',
	},
	pushUpdate: {
		id: 'app.instance.admonitions.shared-instance.publish-button',
		defaultMessage: 'Push update',
	},
	reviewing: {
		id: 'app.instance.admonitions.shared-instance.reviewing-button',
		defaultMessage: 'Reviewing...',
	},
})

const create = defineMessages({
	pending: {
		id: 'servers.backups.admonition.backup-queued.title',
		defaultMessage: 'Backup queued',
	},
	ongoing: {
		id: 'servers.backups.admonition.creating-backup.title',
		defaultMessage: 'Creating backup',
	},
	failed: { id: 'servers.backups.admonition.backup-failed.title', defaultMessage: 'Backup failed' },
	cancelled: {
		id: 'servers.backups.admonition.backup-cancelled.title',
		defaultMessage: 'Backup cancelled',
	},
	completed: {
		id: 'servers.backups.admonition.backup-completed.title',
		defaultMessage: 'Backup finished',
	},
})
const createBody = defineMessages({
	pending: {
		id: 'servers.backups.admonition.backup-queued.description',
		defaultMessage: '{backupName} is queued and will start shortly.',
	},
	ongoing: {
		id: 'servers.backups.admonition.creating-backup.description',
		defaultMessage:
			'Saving world data and server configuration for {backupName}. This can take a few minutes.',
	},
	failed: {
		id: 'servers.backups.admonition.backup-failed.self-hosted-description',
		defaultMessage: 'Something went wrong while creating {backupName}. Please try again.',
	},
	cancelled: {
		id: 'servers.backups.admonition.backup-cancelled.description',
		defaultMessage: 'Backup {backupName} was cancelled.',
	},
	completed: {
		id: 'servers.backups.admonition.backup-completed.description',
		defaultMessage: '{backupName} finished successfully.',
	},
})
const restore = defineMessages({
	pending: {
		id: 'servers.backups.admonition.restore-queued.title',
		defaultMessage: 'Restore queued',
	},
	ongoing: {
		id: 'servers.backups.admonition.restoring-backup.title',
		defaultMessage: 'Restoring from backup',
	},
	failed: {
		id: 'servers.backups.admonition.restore-failed.title',
		defaultMessage: 'Restore failed',
	},
	cancelled: {
		id: 'servers.backups.admonition.restore-cancelled.title',
		defaultMessage: 'Restore cancelled',
	},
	completed: {
		id: 'servers.backups.admonition.restore-successful.title',
		defaultMessage: 'Restore finished',
	},
})
const restoreBody = defineMessages({
	pending: {
		id: 'servers.backups.admonition.restore-queued.description',
		defaultMessage: 'Restoring from {backupName} is queued and will start shortly.',
	},
	ongoing: {
		id: 'servers.backups.admonition.restoring-backup.description',
		defaultMessage: 'Restoring your server from {backupName}. This may take a couple of minutes.',
	},
	failed: {
		id: 'servers.backups.admonition.restore-failed.self-hosted-description',
		defaultMessage: 'Something went wrong while restoring from {backupName}. Please try again.',
	},
	cancelled: {
		id: 'servers.backups.admonition.restore-cancelled.description',
		defaultMessage: 'Restoring from {backupName} was cancelled.',
	},
	completed: {
		id: 'servers.backups.admonition.restore-successful.description',
		defaultMessage: 'Your server has been restored to {backupName} and is ready to start.',
	},
})

type Operation = {
	readonly backupId: string
	readonly operationId: number
	readonly type: OperationType
	readonly state: OperationState
	readonly progress: number
	readonly name: string | undefined
	readonly at: DateTime.Utc
	readonly error: string | null
}

/** What is queued or runs, then what ended last on each backup and nobody dismissed. */
const backupOperations = ({
	activeOperations,
	backups,
}: Pick<BackupsQueue, 'activeOperations' | 'backups'>): ReadonlyArray<Operation> => {
	const active = activeOperations.map((operation): Operation => ({
		backupId: operation.backupId,
		operationId: operation.operationId,
		type: operation.operationType,
		state: operation.startedAt === null ? 'pending' : 'ongoing',
		progress: operation.progress ?? 0,
		name: backups.find((backup) => backup.id === operation.backupId)?.name,
		at: operation.scheduledFor,
		error: null,
	}))
	const ended = backups.flatMap(
		({ id, name, automated, history: [last] }): ReadonlyArray<Operation> =>
			last === undefined ||
			!last.shouldPrompt ||
			last.state === 'pending' ||
			last.state === 'ongoing' ||
			// The schedule makes one every few hours, so only a failure is news.
			(automated && last.operationType === 'create' && last.state === 'completed') ||
			active.some((each) => each.operationId === last.operationId)
				? []
				: [
						{
							backupId: id,
							operationId: last.operationId,
							type: last.operationType,
							state: last.state,
							progress: 0,
							name,
							at: last.completedAt ?? last.scheduledFor,
							error: last.error,
						},
					],
	)
	return [...active, ...ended]
}

const PRIORITY: Record<OperationState, number> = {
	failed: 1,
	ongoing: 2,
	pending: 3,
	completed: 4,
	cancelled: 4,
}
const TYPE = { failed: 'critical', completed: 'success' } as const
const ICON = { failed: TriangleAlertIcon, completed: CheckCircleIcon } as const
const isEnded = (state: OperationState) => state !== 'pending' && state !== 'ongoing'

const outlined = {
	red: '!border !text-red [&>svg]:!text-red !shadow-[inset_0_0_0_1px_var(--color-red)]',
	blue: '!border !text-blue [&>svg]:!text-blue !shadow-[inset_0_0_0_1px_var(--color-blue)]',
}

/**
 * What is going on with a server, above every tab: its installs, its backups and restores, and
 * changes its players do not have yet. The most pressing is in front.
 */
export const ServerBanners = Html.component({
	name: 'ServerBanners',
	props: Schema.Struct({ coreId: Schema.String, server: Server, isOwner: Schema.Boolean }),
	model: Schema.Struct({ expanded: Schema.Boolean, pushing: Schema.Boolean }),
	restore: (model) => ({ ...model, pushing: false }),
	message: Message,
	reads: { intl: I18n },
	queries: {
		installs: {
			query: ServerInstalls,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.server.serverId }),
		},
		backups: {
			query: ServerBackups,
			args: ({ props }) => ({ coreId: props.coreId, serverId: props.server.serverId }),
		},
		...unsharedQueries,
	},
})
	.make({
		init: () => ({ expanded: false, pushing: false }),
		update: {
			ToggledStack: ($) => $.evolve({ expanded: !$.model.expanded }),
			ToggledPush: ($, { open }) => $.evolve({ pushing: open }),
			ClickedStep: ($, { step }) =>
				$.run(
					StepServerBackup.make({
						coreId: $.props.coreId,
						serverId: $.props.server.serverId,
						step,
					}),
				),
			ClickedRetryInstall: ($, { executionId, workflow }) =>
				$.run(RetryInstall.make({ coreId: $.props.coreId, executionId, workflow })),
			ClickedDismissInstall: ($, { executionId }) =>
				$.run(CancelInstall.make({ coreId: $.props.coreId, executionId })),
			ClickedDismissAll: ($, { operationIds, executionIds }) =>
				$.run(
					...executionIds.map((executionId) =>
						CancelInstall.make({ coreId: $.props.coreId, executionId }),
					),
					...operationIds.map((operationId) =>
						StepServerBackup.make({
							coreId: $.props.coreId,
							serverId: $.props.server.serverId,
							step: { _tag: 'Dismiss', operationId },
						}),
					),
				),
			Succeeded: ($) => $.model,
			Failed: ($, { message }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
							text: message,
							type: 'error',
						},
					}),
				),
		},
		view: (h, model) => {
			const { intl } = h.reads
			const t = intl.formatMessage
			const { server } = h.props
			const installs = AsyncResult.isSuccess(h.queries.installs) ? h.queries.installs.value : []
			const operations = AsyncResult.isSuccess(h.queries.backups)
				? backupOperations(h.queries.backups.value)
				: []

			const installing = (run: WorkflowRun) => {
				const { progress, status, executionId, workflow } = run
				const failed = status._tag === 'Failed'
				const done =
					progress === null || progress.total === 0 ? 0 : progress.current / progress.total
				return {
					id: executionId,
					type: failed ? ('critical' as const) : ('info' as const),
					priority: 0,
					content: Admonition(h, {
						type: failed ? 'critical' : 'info',
						header: installHeader(intl, run, server),
						progressColor: 'blue',
						...(failed
							? {
									body: status.error.message,
									dismissible: true,
									onDismiss: Message.ClickedDismissInstall({ executionId }),
									topRightActions: [
										Button(h, {
											type: 'outlined',
											disabled: h.isRunning(RetryInstall),
										})
											.class(outlined.red)
											.on('click', Message.ClickedRetryInstall({ executionId, workflow }))
											.children(
												RotateCounterClockwiseIcon(h).class('size-5').attr('aria-hidden', 'true'),
												t(commonMessages.retryButton),
											),
									],
								}
							: {
									children: [InstallingText(h, { key: executionId })],
									progress: done,
									waiting: done <= 0,
								}),
					}),
				}
			}

			const backingUp = (operation: Operation) => {
				const { state, operationId, backupId } = operation
				const [titles, bodies] =
					operation.type === 'create' ? [create, createBody] : [restore, restoreBody]
				const ongoing = state === 'ongoing'
				// Only a stopped server is restored over.
				const runs = operation.type === 'restore' && isUp(server.power)
				const type = state === 'failed' || state === 'completed' ? TYPE[state] : ('info' as const)
				const icon = state === 'failed' || state === 'completed' ? ICON[state] : InfoIcon
				return {
					id: `backup-${operationId}`,
					type,
					priority: PRIORITY[state],
					content: Admonition(h, {
						key: String(operationId),
						type,
						header: t(titles[state]),
						timestamp: DateTime.toDateUtc(operation.at),
						icon: (iconClass) => icon(h).class(iconClass),
						dismissible: isEnded(state),
						onDismiss: Message.ClickedStep({ step: { _tag: 'Dismiss', operationId } }),
						progress: ongoing ? operation.progress : undefined,
						progressColor: 'blue',
						waiting: ongoing && operation.progress === 0,
						children: [
							h.div
								.class('flex flex-col gap-2')
								.children(
									h.span.children(
										t(bodies[state], { backupName: operation.name ?? t(messages.fallbackName) }),
									),
									state === 'failed' &&
										operation.error !== null &&
										h.span
											.class('break-all font-mono text-sm text-secondary')
											.children(operation.error),
								),
						],
						topRightActions: [
							// A Core only drops what is still queued.
							state === 'pending' &&
								Button(h, { type: 'outlined', disabled: h.isRunning(StepServerBackup) })
									.class(outlined.blue)
									.on('click', Message.ClickedStep({ step: { _tag: 'Cancel', operationId } }))
									.children(t(commonMessages.cancelButton)),
							state === 'failed' &&
								Tooltip(h, {
									key: `retry-tip:${operationId}`,
									text: runs ? 'Stop the server first.' : undefined,
									trigger: Button(h, {
										type: 'outlined',
										disabled: h.isRunning(StepServerBackup) || runs,
									})
										.class(outlined.red)
										.on(
											'click',
											Message.ClickedStep({
												step:
													operation.type === 'create'
														? { _tag: 'Retry', backupId }
														: { _tag: 'RetryRestore', backupId, operationId },
											}),
										)
										.children(
											RotateCounterClockwiseIcon(h).class('size-5').attr('aria-hidden', 'true'),
											t(commonMessages.retryButton),
										),
								}),
						],
					}),
				}
			}

			const items = [
				...installs.map(installing),
				...operations.map(backingUp),
				...(isUnshared(h.queries.preview)
					? [
							{
								id: 'share-update',
								type: 'info' as const,
								priority: 3,
								content: Admonition(h, {
									type: 'info',
									header: t(messages.unpublished),
									body: t(messages.unpublishedBody),
									inlineActions: true,
									actions: [
										Button(h, {
											type: 'colored',
											color: 'blue',
											size: 'lg',
											loading: model.pushing,
										})
											.on('click', Message.ToggledPush({ open: true }))
											.children(
												(model.pushing ? LoaderCircleIcon(h) : UploadIcon(h)).attr(
													'aria-hidden',
													'true',
												),
												t(model.pushing ? messages.reviewing : messages.pushUpdate),
											),
									],
								}),
							},
						]
					: []),
			].toSorted((a, b) => a.priority - b.priority)

			const operationIds = operations.flatMap(({ state, operationId }) =>
				isEnded(state) ? [operationId] : [],
			)
			const executionIds = installs.flatMap(({ status, executionId }) =>
				status._tag === 'Failed' ? [executionId] : [],
			)
			return h.div.class('w-full empty:hidden').children(
				StackedAdmonitions(h, {
					intl,
					items,
					expanded: model.expanded,
					onToggle: Message.ToggledStack(),
					onDismissAll:
						operationIds.length + executionIds.length > 0
							? Message.ClickedDismissAll({ operationIds, executionIds })
							: undefined,
				}),
				model.pushing &&
					PublishModal(h, {
						key: 'push',
						props: {
							instanceId: server.serverId,
							serverCoreId: null,
							server: {
								coreId: h.props.coreId,
								running: isUp(server.power),
								before: null,
							},
						},
						onEmit: { Closed: () => Message.ToggledPush({ open: false }) },
					}),
			)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(
				ServerInstalls.layer,
				ServerBackups.layer,
				ServerPlayers.layer,
				PublishPreview.layer,
				StepServerBackup.layer,
				CancelInstall.layer,
				RetryInstall.layer,
			),
		),
	)
