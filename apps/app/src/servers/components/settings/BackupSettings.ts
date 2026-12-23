import type { BackupOptions } from '@amberite/contracts/core'
import { Backend } from '@amberite/client-runtime/backend'
import { Cores } from '@amberite/client-runtime/core'
import { dangerous, ServerBackups } from '@amberite/client-runtime/servers'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { SegmentedControl } from '@amberite/ui/components/base/SegmentedControl'
import { Slider } from '@amberite/ui/components/base/Slider'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { SaveBanner } from '@amberite/ui/components/servers/SaveBanner'
import { useFormatDateTime } from '@amberite/ui/composables/format-date-time'
import { defineMessages, type VIntl } from '@amberite/ui/composables/i18n'
import { SettingsToggleRow } from '@amberite/ui/layouts/shared/settings/SettingsRows'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../../../causeMessage.ts'
import { BackupPreviewList } from '../BackupPreviewList.ts'
import { onCore } from '../../onCore.ts'
import { PageEvents, pageProps, target, targetOf, toast } from './calls.ts'

const messages = defineMessages({
	autoTitle: { id: 'servers.settings.backups.auto.title', defaultMessage: 'Auto backups' },
	autoDescription: {
		id: 'servers.settings.backups.auto.description',
		defaultMessage: 'Back up your server on a schedule.',
	},
	intervalTitle: {
		id: 'servers.settings.backups.interval.title',
		defaultMessage: 'Back up every',
	},
	keepTitle: {
		id: 'servers.settings.backups.keep.title',
		defaultMessage: 'Automatic backups kept',
	},
	keepDescription: {
		id: 'servers.settings.backups.keep.description',
		defaultMessage:
			'Older automatic backups are deleted. The other {manual} of {limit} slots hold backups you make yourself.',
	},
	saveErrorTitle: {
		id: 'servers.settings.backups.save.error-title',
		defaultMessage: 'Failed to update backup settings',
	},
	hours: { id: 'servers.backups.interval.hours', defaultMessage: '{hours}h' },
	days: {
		id: 'servers.backups.interval.days',
		defaultMessage: '{days, plural, one {# day} other {# days}}',
	},
	weekly: { id: 'servers.backups.interval.weekly', defaultMessage: 'Weekly' },
	rotationHeader: {
		id: 'servers.backups.rotation-modal.header',
		defaultMessage: 'Remove auto backups?',
	},
	rotationWarning: {
		id: 'servers.backups.rotation-modal.admonition-header',
		defaultMessage: 'Deletion warning',
	},
	rotationBody: {
		id: 'servers.backups.rotation-modal.admonition-body',
		defaultMessage:
			'Fewer auto backup slots means {count, plural, one {your oldest auto backup} other {your # oldest auto backups}} will be permanently deleted. This cannot be undone.',
	},
	rotationBackups: {
		id: 'servers.backups.rotation-modal.backups-label',
		defaultMessage: '{count, plural, one {Backup} other {Backups ({count})}}',
	},
	rotationConfirm: {
		id: 'servers.backups.rotation-modal.confirm',
		defaultMessage: 'Save and delete',
	},
})

/** Hours between automatic backups, as the page offers them. */
const INTERVALS = [6, 12, 24, 48, 168]
const DEFAULT_AUTO_SLOTS = 5
const MAX_SLOTS = 15

const intervalLabel = ({ formatMessage: t }: VIntl, hours: number) =>
	hours === 168
		? t(messages.weekly)
		: hours > 24 && hours % 24 === 0
			? t(messages.days, { days: hours / 24 })
			: t(messages.hours, { hours })

const slotLimit = (options: BackupOptions) => Math.min(options.limit, MAX_SLOTS)

const Schedule = Schema.Struct({
	auto: Schema.Boolean,
	interval: Schema.Number,
	kept: Schema.Number,
})
type Schedule = typeof Schedule.Type

const savedSchedule = (options: BackupOptions): Schedule => ({
	auto: options.splitAutomatic > 0,
	interval: options.interval,
	// Off keeps no automatic backups; turning it on starts from the default.
	kept: Math.min(
		options.splitAutomatic > 0 ? options.splitAutomatic : DEFAULT_AUTO_SLOTS,
		slotLimit(options),
	),
})

const Message = UiSchema.TaggedEnum({
	Changed: { draft: Schedule },
	ClickedReset: {},
	ClickedSave: { deleteExcess: Schema.Boolean },
	Saved: {},
	/** Nothing is saved yet: fewer slots would delete these backups. */
	WouldDelete: { backupIds: Schema.Array(Schema.String) },
	ClosedRotation: {},
	Failed: { reason: Schema.String },
})

/** Changes the schedule. One that would delete backups only does with `deleteExcess`. */
class SaveSchedule extends Command.Service<SaveSchedule>()('servers/SaveSchedule', {
	args: {
		...target,
		splitAutomatic: Schema.Number,
		splitManual: Schema.Number,
		interval: Schema.NullOr(Schema.Number),
		deleteExcess: Schema.Boolean,
	},
	success: Message,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const cores = yield* Cores
			const backend = yield* Backend
			return ({ coreId, ...change }) =>
				onCore(cores, coreId, (core) =>
					change.deleteExcess
						? Effect.flatMap(dangerous(coreId), (ticket) => core.SetBackupOptions(change, ticket))
						: core.SetBackupOptions(change),
				).pipe(
					Effect.provideService(Backend, backend),
					Effect.matchCause({
						onSuccess: ({ applied, backupIds }) =>
							applied ? Message.Saved() : Message.WouldDelete({ backupIds }),
						onFailure: (cause) => Message.Failed({ reason: causeMessage(cause) }),
					}),
				)
		}),
	)
}

/** When the server backs itself up, and how many of those backups it keeps. */
export const BackupSettings = Html.component({
	name: 'ServerBackupSettings',
	props: Schema.Struct(pageProps),
	model: Schema.Struct({
		draft: Schema.NullOr(Schedule),
		rotation: Schema.Struct({ open: Schema.Boolean, backupIds: Schema.Array(Schema.String) }),
	}),
	message: Message,
	events: PageEvents,
	reads: { intl: I18n },
	queries: { backups: { query: ServerBackups, args: ({ props }) => targetOf(props) } },
})
	.make({
		init: () => ({ draft: null, rotation: { open: false, backupIds: [] } }),
		update: {
			Changed: ($, { draft }) => $.evolve({ draft }),
			ClickedReset: ($) => $.evolve({ draft: null }),
			ClickedSave: ($, { deleteExcess }) => {
				const { backups } = $.queries
				const { draft } = $.model
				if (!AsyncResult.isSuccess(backups) || draft === null) return $.model
				const limit = slotLimit(backups.value.options)
				return $.evolve({ rotation: { ...$.model.rotation, open: false } }).run(
					SaveSchedule.make({
						...targetOf($.props),
						splitAutomatic: draft.auto ? draft.kept : 0,
						splitManual: draft.auto ? limit - draft.kept : limit,
						interval: draft.auto ? draft.interval : null,
						deleteExcess,
					}),
				)
			},
			Saved: ($) => $.evolve({ draft: null }),
			WouldDelete: ($, { backupIds }) => $.evolve({ rotation: { open: true, backupIds } }),
			ClosedRotation: ($) => $.evolve({ rotation: { ...$.model.rotation, open: false } }),
			Failed: ($, { reason }) =>
				$.send(
					Notifications,
					toast('error', $.reads.intl.formatMessage(messages.saveErrorTitle), reason),
				),
		},
		view: (h, model) => {
			const { intl } = h.reads
			const t = intl.formatMessage
			const { backups } = h.queries
			if (!AsyncResult.isSuccess(backups))
				return h.div
					.class('flex flex-1 items-center justify-center text-secondary')
					.children(
						AsyncResult.isFailure(backups) &&
							"Can't reach this server's backups. Check that your Core is running, then try again.",
					)
			const { options } = backups.value
			const saved = savedSchedule(options)
			const schedule = model.draft ?? saved
			const limit = slotLimit(options)
			const change = (changes: Partial<Schedule>) =>
				Message.Changed({ draft: { ...schedule, ...changes } })
			const intervals = INTERVALS.includes(saved.interval)
				? INTERVALS
				: [...INTERVALS, saved.interval].toSorted((a, b) => a - b)
			const changed =
				schedule.auto !== saved.auto ||
				(schedule.auto && (schedule.kept !== saved.kept || schedule.interval !== saved.interval))
			const saving = h.isRunning(SaveSchedule)
			const rotated = backups.value.backups.filter(({ id }) =>
				model.rotation.backupIds.includes(id),
			)
			const heading = (text: string) =>
				h.h3.class('m-0 text-lg font-semibold text-contrast').children(text)
			return h.div.class('flex flex-1 flex-col').children(
				h.div.class('flex flex-col gap-6').children(
					h.div.class('border-0 border-b border-solid border-surface-5 pb-6').children(
						SettingsToggleRow(h, {
							id: 'auto-backups',
							title: t(messages.autoTitle),
							description: t(messages.autoDescription),
							value: schedule.auto,
							onInput: (auto) => change({ auto }),
						}),
					),
					h.div.class('flex flex-col gap-6', !schedule.auto && 'opacity-50').children(
						h.div.class('flex flex-col gap-2.5').children(
							heading(t(messages.intervalTitle)),
							SegmentedControl(h, {
								label: t(messages.intervalTitle),
								layout: 'equal',
								disabled: !schedule.auto,
								items: intervals.map((hours) => ({
									value: String(hours),
									label: intervalLabel(intl, hours),
									neutral: true,
								})),
								value: String(schedule.interval),
								onSelect: (hours) => change({ interval: Number(hours) }),
							}),
						),
						h.div.class('flex flex-col gap-2.5').children(
							heading(t(messages.keepTitle)),
							Slider(h, {
								label: t(messages.keepTitle),
								min: 1,
								max: limit,
								step: 1,
								value: schedule.kept,
								disabled: !schedule.auto,
								onInput: (kept) => change({ kept }),
								onChange: (kept) => change({ kept }),
							}),
							h.p
								.class('m-0')
								.children(t(messages.keepDescription, { manual: limit - schedule.kept, limit })),
						),
					),
				),
				(changed || saving) &&
					SaveBanner(h, {
						saving,
						onReset: Message.ClickedReset(),
						onSave: Message.ClickedSave({ deleteExcess: false }),
					}),
				NewModal(h, {
					key: 'rotation',
					props: {
						open: model.rotation.open,
						header: t(messages.rotationHeader),
						fade: 'danger',
						width: '500px',
						hasActions: true,
					},
					onEmit: { Hide: () => Message.ClosedRotation(), AfterHide: () => undefined },
					slots: {
						body: h.div.class('flex flex-col gap-6').children(
							Admonition(h, {
								type: 'critical',
								header: t(messages.rotationWarning),
								body: t(messages.rotationBody, { count: model.rotation.backupIds.length }),
							}),
							rotated.length > 0 &&
								BackupPreviewList(h, {
									label: t(messages.rotationBackups, { count: rotated.length }),
									backups: rotated,
									formatDate: useFormatDateTime(intl, { dateStyle: 'long', timeStyle: 'short' }),
								}),
						),
						actions: h.div.class('flex justify-end gap-2').children(
							Button(h, { type: 'outlined' })
								.on('click', Message.ClosedRotation())
								.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
							Button(h, { type: 'colored', color: 'red' })
								.on('click', Message.ClickedSave({ deleteExcess: true }))
								.children(TrashIcon(h).attr('aria-hidden', 'true'), t(messages.rotationConfirm)),
						),
					},
				}),
			)
		},
	})
	.pipe(Component.provide(Layer.mergeAll(ServerBackups.layer, SaveSchedule.layer)))
