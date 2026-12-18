import { Backend } from '@amberite/client-runtime/backend'
import { Engine } from '@amberite/client-runtime/engine'
import { type ShareStorage, ShareStorage as ShareStorageSchema } from '@amberite/contracts/backend'
import { SharedHistorySettings } from '@amberite/contracts/engine'
import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import { SegmentedBar } from '@amberite/effect-ui/components/base/SegmentedBar'
import { Table } from '@amberite/effect-ui/components/base/Table'
import { Tooltip } from '@amberite/effect-ui/components/floating/Tooltip'
import { ConfirmModal } from '@amberite/effect-ui/components/modal/ConfirmModal'
import { useFormatBytes } from '@amberite/effect-ui/composables/format-bytes'
import { defineMessages } from '@amberite/effect-ui/composables/i18n'
import { I18n } from '@amberite/effect-ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/effect-ui/providers/notifications'
import UpdatedIcon from '@modrinth/assets/icons/updated.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Query, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { AppRoute } from '../routes.ts'

const messages = defineMessages({
	loadError: {
		id: 'app.settings.sharing.load-error',
		defaultMessage: 'Could not load your shared storage',
	},
	tryAgain: { id: 'app.settings.sharing.try-again', defaultMessage: 'Try again' },
	storage: { id: 'app.settings.sharing.storage', defaultMessage: 'Storage' },
	usedOf: { id: 'app.settings.sharing.used-of', defaultMessage: '{used} of {allowance}' },
	instance: { id: 'app.settings.sharing.column.instance', defaultMessage: 'Instance' },
	versions: { id: 'app.settings.sharing.column.versions', defaultMessage: 'Versions' },
	size: { id: 'app.settings.sharing.column.size', defaultMessage: 'Size' },
	empty: { id: 'app.settings.sharing.empty', defaultMessage: 'No shared instances' },
	onlyOnCore: { id: 'app.settings.sharing.only-on-core', defaultMessage: 'Only on your Core' },
	openHistory: { id: 'app.settings.sharing.open-history', defaultMessage: 'Open history' },
	versionsKept: { id: 'app.settings.sharing.versions-kept', defaultMessage: 'Versions kept' },
	all: { id: 'app.settings.sharing.versions-kept.all', defaultMessage: 'All' },
	deleteTitle: {
		id: 'app.settings.sharing.delete-old.title',
		defaultMessage: 'Delete {count} old {count, plural, one {version} other {versions}}?',
	},
	deleteDescription: {
		id: 'app.settings.sharing.delete-old.description',
		defaultMessage: 'Each shared instance keeps only its last {kept}.',
	},
	delete: { id: 'app.settings.sharing.delete-old.proceed', defaultMessage: 'Delete' },
	keptError: {
		id: 'app.settings.sharing.kept-error',
		defaultMessage: 'Could not change kept versions',
	},
})

/** The slider's top, which keeps every version. The engine stores that as null. */
const MAX_KEPT = 50
const SHARE_COLORS = ['bg-brand', 'bg-blue', 'bg-purple', 'bg-red', 'bg-gray']

/**
 * The shares that use the allowance, largest first, each with the color it has in the storage
 * bar. The rest are only on the owner's own Cores.
 */
const countedShares = (storage: ShareStorage) =>
	storage.shares
		.filter((share) => share.counted)
		.toSorted((a, b) => b.used - a.used)
		.map((share, index) => ({
			...share,
			color: SHARE_COLORS[index % SHARE_COLORS.length] ?? 'bg-gray',
		}))

/** How many versions keeping only the last `kept` of each share's history would delete. */
const droppedBy = (history: SharedHistorySettings, kept: number) =>
	Object.values(history.entries).reduce((total, count) => total + Math.max(count - kept, 0), 0)

const StorageTag = Query.Tag('settings/share-storage')
const HistoryTag = Query.Tag('settings/shared-history')

/** The account's shared storage: its allowance and the shares it owns. */
class GetShareStorage extends Query.Service<GetShareStorage>()('settings/GetShareStorage', {
	args: {},
	success: ShareStorageSchema,
	error: Schema.String,
	tags: [StorageTag],
	staleTime: '1 minute',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Backend,
			(backend) => () => backend.GetShareStorage().pipe(Effect.mapError((error) => error.message)),
		),
	)
}

/** How many versions each share's history on this machine keeps, and how many each has. */
class GetHistorySettings extends Query.Service<GetHistorySettings>()(
	'settings/GetHistorySettings',
	{
		args: {},
		success: SharedHistorySettings,
		error: Schema.String,
		tags: [HistoryTag],
		staleTime: '0 millis',
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => () =>
				engine.GetSharedHistorySettings().pipe(Effect.mapError((error) => error.message)),
		),
	)
}

/** Each share's instance on this machine, by share id, live. */
class SharedInstanceIds extends Query.StreamService<SharedInstanceIds>()(
	'settings/SharedInstanceIds',
	{ success: Schema.Record(Schema.String, Schema.String) },
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => () =>
				engine.WatchInstances().pipe(
					Stream.map((instances) =>
						Object.fromEntries(
							instances.flatMap((instance) =>
								instance.sharedInstance ? [[instance.sharedInstance.id, instance.id]] : [],
							),
						),
					),
					Stream.orDie,
				),
		),
	)
}

class ReloadStorage extends Command.Service<ReloadStorage>()('settings/ReloadStorage', {
	args: {},
	success: Schema.Void,
	invalidates: () => [StorageTag],
}) {
	static readonly layer = this.toLayer(Effect.succeed(() => Effect.void))
}

export class SetHistoryKept extends Command.Service<SetHistoryKept>()('settings/SetHistoryKept', {
	args: { kept: Schema.NullOr(Schema.Number) },
	success: Schema.Void,
	error: Schema.String,
	invalidates: () => [HistoryTag, StorageTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ kept }) =>
					engine.SetSharedHistoryKept({ kept }).pipe(
						Effect.asVoid,
						Effect.mapError((error) => error.message),
					),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	ClickedReload: {},
	Slid: { value: Schema.Number },
	Released: { value: Schema.Number },
	ConfirmedKept: {},
	HidConfirm: {},
	Saved: {},
	Failed: { detail: Schema.String },
	Done: {},
})

const saveKept = (kept: number) =>
	SetHistoryKept.make({ kept: kept >= MAX_KEPT ? null : kept }).pipe(
		Command.match({
			onSuccess: () => Message.Saved(),
			onFailure: (detail) => Message.Failed({ detail }),
		}),
	)

/**
 * The account's shared storage: how much of its allowance its shares use and each share's part
 * of it. Below it, how many versions each share's history on this machine keeps. Deleting single
 * versions is on each instance's History tab.
 */
export const SharingTabNoDeps = Html.component({
	name: 'SharingTab',
	model: Schema.Struct({
		/** What the slider shows while it differs from the saved setting. */
		kept: Schema.NullOr(Schema.Number),
		confirming: Schema.Boolean,
		saving: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		storage: { query: GetShareStorage, args: () => ({}) },
		history: { query: GetHistorySettings, args: () => ({}) },
		instances: { query: SharedInstanceIds, args: () => ({}) },
	},
}).make({
	init: () => ({ kept: null, confirming: false, saving: false }),
	update: {
		ClickedReload: ($) => $.run(ReloadStorage.make().pipe(Command.asNoop)),
		Slid: ($, { value }) => $.evolve({ kept: () => value }),
		Released: ($, { value }) => {
			const history = $.queries.history
			if (!AsyncResult.isSuccess(history)) return $.model
			if (value === (history.value.kept ?? MAX_KEPT)) return $.evolve({ kept: () => null })
			if (value < MAX_KEPT && droppedBy(history.value, value) > 0) {
				return $.evolve({ kept: () => value, confirming: () => true })
			}
			return $.evolve({ kept: () => value, saving: () => true }).run(saveKept(value))
		},
		ConfirmedKept: ($) =>
			$.model.kept === null
				? $.model
				: $.evolve({ saving: () => true }).run(saveKept($.model.kept)),
		// Closing without confirming puts the slider back.
		HidConfirm: ($) =>
			$.evolve({ confirming: () => false, kept: (kept) => ($.model.saving ? kept : null) }),
		Saved: ($) => $.evolve({ saving: () => false, kept: () => null }),
		Failed: ($, { detail }) =>
			$.evolve({ saving: () => false, kept: () => null }).send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(messages.keptError),
						text: detail,
						type: 'error',
					},
				}),
			),
		Done: ($) => $.model,
	},
	view: (h, model) => {
		const intl = h.reads.intl
		const t = intl.formatMessage
		const formatBytes = useFormatBytes(intl)
		const { storage, history, instances } = h.queries
		if (!AsyncResult.isSuccess(storage)) {
			return AsyncResult.isFailure(storage)
				? h.div
						.class('flex items-center justify-between gap-4')
						.children(
							h.span.class('text-red').children(t(messages.loadError)),
							Button(h, { nativeType: 'button', disabled: storage.waiting })
								.on('click', Message.ClickedReload())
								.children(UpdatedIcon(h).attr('aria-hidden', 'true'), t(messages.tryAgain)),
						)
				: h.div
		}
		const counted = countedShares(storage.value)
		const colors = new Map(counted.map((share) => [share.id, share.color]))
		const instanceIds = AsyncResult.isSuccess(instances) ? instances.value : {}
		const entries = AsyncResult.isSuccess(history) ? history.value.entries : {}
		const rows = storage.value.shares
			.toSorted((a, b) => Number(b.counted) - Number(a.counted) || b.size - a.size)
			.map((share) => ({
				id: share.id,
				name: share.name,
				instanceId: instanceIds[share.id] ?? null,
				color: colors.get(share.id) ?? null,
				versions: entries[share.id] ?? 0,
				size: share.size,
			}))
		const saved = AsyncResult.isSuccess(history) ? (history.value.kept ?? MAX_KEPT) : MAX_KEPT
		const kept = model.kept ?? saved
		const dropping = AsyncResult.isSuccess(history) ? droppedBy(history.value, kept) : 0
		const over = storage.value.used > storage.value.allowance
		return h.div.class('flex flex-col gap-6').children(
			ConfirmModal(h, {
				key: 'confirm-kept',
				props: {
					open: model.confirming,
					title: t(messages.deleteTitle, { count: dropping }),
					description: t(messages.deleteDescription, { kept }),
					proceedLabel: t(messages.delete),
					markdown: false,
				},
				onEmit: {
					Proceed: () => Message.ConfirmedKept(),
					Hide: () => Message.HidConfirm(),
					AfterHide: () => undefined,
				},
			}),
			h.section
				.class('flex flex-col gap-3')
				.attr('aria-labelledby', 'sharing-storage-title')
				.children(
					h.div.class('flex items-baseline justify-between gap-4').children(
						h.h2
							.id('sharing-storage-title')
							.class('m-0 text-lg font-semibold text-contrast')
							.children(t(messages.storage)),
						h.span
							.class('font-semibold tabular-nums', over ? 'text-red' : 'text-contrast')
							.children(
								t(messages.usedOf, {
									used: formatBytes(storage.value.used, 1),
									allowance: formatBytes(storage.value.allowance, 0),
								}),
							),
					),
					SegmentedBar(h, {
						segments: counted.map((share) => ({
							id: share.id,
							label: share.name,
							value: share.used,
							color: share.color,
							display: formatBytes(share.used, 1),
						})),
						max: storage.value.allowance,
					}),
				),
			Table(h, {
				columns: [
					{ key: 'name', label: t(messages.instance) },
					{ key: 'versions', label: t(messages.versions), width: '7rem' },
					{ key: 'size', label: t(messages.size), width: '7rem', align: 'right' },
				],
				data: rows,
				emptyState: [
					h.div
						.class('flex h-24 items-center justify-center text-secondary')
						.children(t(messages.empty)),
				],
				cells: {
					name: ({ row }) => [
						h.span.class('flex min-w-0 items-center gap-2').children(
							row.color === null
								? Tooltip(h, {
										key: `core-${row.id}`,
										text: t(messages.onlyOnCore),
										trigger: h.button
											.attrs({ type: 'button', 'aria-label': t(messages.onlyOnCore) })
											.class(
												'size-3 shrink-0 cursor-default rounded-full border-2 border-solid border-surface-5 bg-transparent p-0',
											),
									})
								: h.span
										.class('size-3 shrink-0 rounded-full', row.color)
										.attr('aria-hidden', 'true'),
							row.instanceId === null
								? h.span.class('truncate font-semibold text-contrast').children(row.name)
								: Tooltip(h, {
										key: `history-${row.id}`,
										text: t(messages.openHistory),
										trigger: h.a
											.attr(
												'href',
												AppRoute.InstanceHistory.href({ params: { id: row.instanceId } }),
											)
											.class('min-w-0 truncate font-semibold text-contrast hover:underline')
											.children(row.name),
									}),
						),
					],
					versions: ({ row }) => [h.span.class('tabular-nums').children(String(row.versions))],
					size: ({ row }) => [
						h.span.class('tabular-nums text-contrast').children(formatBytes(row.size, 1)),
					],
				},
			}),
			h.section
				.class('flex flex-col gap-2.5')
				.attr('aria-labelledby', 'sharing-kept-title')
				.children(
					h.div
						.class('flex items-baseline justify-between gap-4')
						.children(
							h.h2
								.id('sharing-kept-title')
								.class('m-0 text-lg font-semibold text-contrast')
								.children(t(messages.versionsKept)),
							h.span
								.class('font-semibold tabular-nums text-contrast')
								.children(kept >= MAX_KEPT ? t(messages.all) : String(kept)),
						),
					// Saves when released, so dragging past a value deletes nothing.
					h.input
						.attrs({
							type: 'range',
							min: '1',
							max: String(MAX_KEPT),
							step: '1',
							'aria-labelledby': 'sharing-kept-title',
						})
						.prop('value', String(kept))
						.prop('disabled', model.saving || !AsyncResult.isSuccess(history))
						.class(
							'h-5! min-h-0! w-full cursor-pointer appearance-auto! bg-transparent! p-0! shadow-none! accent-brand disabled:cursor-not-allowed',
						)
						.on('input', ({ value }) => Message.Slid({ value: Number(value) }))
						.on('change', ({ value }) => Message.Released({ value: Number(value) })),
				),
		)
	},
})

export const SharingTab = SharingTabNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			GetShareStorage.layer,
			GetHistorySettings.layer,
			SharedInstanceIds.layer,
			ReloadStorage.layer,
			SetHistoryKept.layer,
		),
	),
)
