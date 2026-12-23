import { Where } from '@amberite/client-runtime/instances'
import { Avatar } from '@amberite/ui/components/base/Avatar'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Checkbox } from '@amberite/ui/components/base/Checkbox'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CircleAlertIcon from '@modrinth/assets/icons/circle-alert.svg?view'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import RightArrowIcon from '@modrinth/assets/icons/right-arrow.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import { uuidV4Unsafe } from 'effect/crypto/SecureRandom'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../causeMessage.ts'
import { engines, onEngine } from '../engineCall.ts'

const messages = defineMessages({
	header: { id: 'update-all-modal.header', defaultMessage: 'Update projects' },
	project: { id: 'update-all-modal.project', defaultMessage: 'Project' },
	versions: { id: 'update-all-modal.versions', defaultMessage: 'Current version / New version' },
	selectAll: { id: 'update-all-modal.select-all', defaultMessage: 'Select all projects' },
	selectProject: {
		id: 'update-all-modal.select-project',
		defaultMessage: 'Select {project} for update',
	},
	warning: {
		id: 'update-all-modal.warning',
		defaultMessage:
			'We can’t guarantee updates are safe for your worlds. Review the changelogs and consider a backup.',
	},
	serverWarning: {
		id: 'update-all-modal.warning-server',
		defaultMessage:
			'We can’t guarantee updates will be safe for your server. Review the changelogs and consider a backup.',
	},
	update: {
		id: 'update-all-modal.update',
		defaultMessage: 'Update {count, plural, one {# project} other {# projects}}',
	},
	empty: { id: 'update-all-modal.empty', defaultMessage: 'No updates available.' },
	failed: { id: 'update-all-modal.failed', defaultMessage: 'Could not start the update' },
})

/** A file with an update, as the modal lists it. */
export const UpdateItem = Schema.Struct({
	path: Schema.String,
	title: Schema.String,
	iconUrl: Schema.NullOr(Schema.String),
	current: Schema.String,
	next: Schema.String,
	versionId: Schema.String,
})
export type UpdateItem = typeof UpdateItem.Type

const Message = UiSchema.TaggedEnum({
	Selected: { path: Schema.String, selected: Schema.Boolean },
	SelectedAll: { selected: Schema.Boolean },
	ClickedUpdate: {},
	Started: {},
	Failed: { reason: Schema.String },
	Hid: {},
})

const UpdateAllModalEvents = UiSchema.TaggedEnum({ Closed: {} })

/**
 * Starts one update of many files as a workflow, which the download manager follows and can cancel.
 * Cancelling it puts the content folders back.
 */
class BulkUpdate extends Command.Service<BulkUpdate>()('content/BulkUpdate', {
	args: {
		where: Where,
		instanceId: Schema.String,
		updates: Schema.Array(Schema.Struct({ projectPath: Schema.String, versionId: Schema.String })),
	},
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			engines,
			(context) =>
				({ where, instanceId, updates }) =>
					onEngine(where, (engine) =>
						engine.BulkUpdateContentDiscard({ runId: uuidV4Unsafe(), instanceId, updates }),
					).pipe(
						Effect.matchCause({
							onSuccess: () => Message.Started(),
							onFailure: (cause) => Message.Failed({ reason: causeMessage(cause) }),
						}),
						Effect.provideContext(context),
					),
		),
	)
}

/**
 * Picks which files of `items` to update, each to the newest compatible version the engine found.
 * The parent owns `open` and sets it false on `Closed`.
 */
export const UpdateAllModal = Html.component({
	name: 'UpdateAllModal',
	props: Schema.Struct({
		open: Schema.Boolean,
		where: Where,
		instanceId: Schema.String,
		items: Schema.Array(UpdateItem),
	}),
	model: Schema.Struct({ unselected: Schema.Array(Schema.String) }),
	message: Message,
	events: UpdateAllModalEvents,
	reads: { intl: I18n },
})
	.make({
		init: () => ({ unselected: [] }),
		update: {
			Selected: ($, { path, selected }) =>
				$.evolve({
					unselected: (paths) => (selected ? paths.filter((p) => p !== path) : [...paths, path]),
				}),
			SelectedAll: ($, { selected }) =>
				$.evolve({ unselected: selected ? [] : $.props.items.map(({ path }) => path) }),
			ClickedUpdate: ($) =>
				$.run(
					BulkUpdate.make({
						where: $.props.where,
						instanceId: $.props.instanceId,
						updates: $.props.items
							.filter(({ path }) => !$.model.unselected.includes(path))
							.map(({ path, versionId }) => ({ projectPath: path, versionId })),
					}),
				),
			Started: ($) => $.evolve({ unselected: [] }).emit(UpdateAllModalEvents.Closed()),
			Failed: ($, { reason }) =>
				$.send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(messages.failed),
							text: reason,
							type: 'error',
						},
					}),
				),
			Hid: ($) => $.evolve({ unselected: [] }).emit(UpdateAllModalEvents.Closed()),
		},
		view: (h, { unselected }) => {
			const intl = h.reads.intl
			const { items, open, where } = h.props
			const count = items.filter(({ path }) => !unselected.includes(path)).length
			const allSelected = items.length > 0 && count === items.length
			const running = h.isRunning(BulkUpdate)
			return NewModal(h, {
				props: {
					open,
					header: intl.formatMessage(messages.header),
					width: '1024px',
					maxWidth: '1024px',
					noPadding: true,
					focusHeader: true,
					disableClose: running,
					bodyClass: '!rounded-xl !bg-surface-3',
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex flex-col').children(
						h.div
							.class(
								'max-h-[min(840px,calc(100dvh-17rem))] min-h-[min(550px,calc(100dvh-17rem))] overflow-auto bg-surface-3',
							)
							.children(
								items.length === 0
									? h.p
											.class('m-0 p-6 text-center text-secondary')
											.children(intl.formatMessage(messages.empty))
									: h.div.class('flex flex-col').children(
											h.div
												.class(
													'grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] border-0 border-b border-solid border-surface-5 font-semibold',
												)
												.children(
													h.div.class('flex items-center gap-3 px-4 py-3').children(
														Checkbox(h, {
															key: 'all',
															value: allSelected,
															indeterminate: count > 0 && !allSelected,
															disabled: running,
															description: intl.formatMessage(messages.selectAll),
															onInput: (selected) => Message.SelectedAll({ selected }),
														}),
														intl.formatMessage(messages.project),
													),
													h.div
														.class('flex items-center px-4 py-3')
														.children(intl.formatMessage(messages.versions)),
												),
											items.map((item, index) =>
												h.div
													.key(item.path)
													.class(
														'grid h-[57px] grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center border-0 border-b border-solid border-surface-5',
														index % 2 ? 'bg-surface-1.5' : 'bg-surface-2',
													)
													.children(
														h.div.class('flex min-w-0 items-center gap-3 px-4').children(
															Checkbox(h, {
																key: `select:${item.path}`,
																value: !unselected.includes(item.path),
																disabled: running,
																description: intl.formatMessage(messages.selectProject, {
																	project: item.title,
																}),
																onInput: (selected) =>
																	Message.Selected({ path: item.path, selected }),
															}),
															Avatar(h, {
																key: `icon:${item.path}`,
																props: {
																	src: item.iconUrl,
																	alt: item.title,
																	size: '28px',
																	noShadow: true,
																},
															}),
															h.span
																.class('min-w-0 truncate font-medium text-contrast')
																.children(item.title),
														),
														h.div
															.class('flex min-w-0 items-center gap-2 px-4')
															.children(
																h.span.class('min-w-0 flex-1 truncate').children(item.current),
																RightArrowIcon(h).class('size-5 shrink-0 text-secondary'),
																h.span
																	.class('min-w-0 flex-1 truncate font-semibold text-contrast')
																	.children(item.next),
															),
													),
											),
										),
							),
						h.div
							.class(
								'flex shrink-0 items-center justify-between gap-4 border-0 border-t border-solid border-surface-5 p-6',
							)
							.children(
								h.div
									.class('flex min-w-0 flex-1 items-start gap-2')
									.children(
										CircleAlertIcon(h).class('size-6 shrink-0 text-orange'),
										h.p
											.class('m-0 leading-6')
											.children(
												intl.formatMessage(
													where._tag === 'Core' ? messages.serverWarning : messages.warning,
												),
											),
									),
								h.div.class('flex shrink-0 gap-2').children(
									Button(h, { type: 'outlined', disabled: running })
										.on('click', Message.Hid())
										.children(XIcon(h), intl.formatMessage(commonMessages.cancelButton)),
									Button(h, { type: 'colored', color: 'brand', disabled: running || count === 0 })
										.on('click', Message.ClickedUpdate())
										.children(
											DownloadIcon(h),
											h.span
												.class('tabular-nums')
												.children(intl.formatMessage(messages.update, { count })),
										),
								),
							),
					),
				},
			})
		},
	})
	.pipe(Component.provide(BulkUpdate.layer))
