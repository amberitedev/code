import { Engine } from '@amberite/client-runtime/engine'
import { StoreUsage } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { SegmentedBar } from '@amberite/ui/components/base/SegmentedBar'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { SettingsCard, SettingsRow } from '@amberite/ui/layouts/shared/settings/SettingsRows'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import LoaderCircleIcon from '@modrinth/assets/icons/loader-circle.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Query, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'

export const contentStorageMessages = defineMessages({
	title: { id: 'app.settings.resource-management.store.title', defaultMessage: 'Content storage' },
	description: {
		id: 'app.settings.resource-management.store.description',
		defaultMessage: 'Save space by reusing game installs, mods and packs across your instances.',
	},
	calculating: {
		id: 'app.settings.resource-management.store.calculating',
		defaultMessage: 'Calculating',
	},
	stored: { id: 'app.settings.resource-management.store.total', defaultMessage: '{size} stored' },
	unique: { id: 'app.settings.resource-management.store.unique.label', defaultMessage: 'Unique' },
	shared: { id: 'app.settings.resource-management.store.shared.label', defaultMessage: 'Shared' },
	unused: { id: 'app.settings.resource-management.store.unused.label', defaultMessage: 'Orphaned' },
	legend: {
		id: 'app.settings.resource-management.store.legend',
		defaultMessage:
			'Unique: used by one instance. Shared: stored once and used by several. Orphaned: downloaded, but no instance uses it now.',
	},
	clear: { id: 'app.settings.resource-management.store.clear', defaultMessage: 'Clear unused' },
	clearing: { id: 'app.settings.resource-management.store.clearing', defaultMessage: 'Clearing…' },
	clearDescription: {
		id: 'app.settings.resource-management.store.clear.description',
		defaultMessage: 'Delete unused downloaded content',
	},
	limit: {
		id: 'app.settings.resource-management.store.cache-limit.label',
		defaultMessage: 'Keep unused downloads',
	},
	limitDescription: {
		id: 'app.settings.resource-management.store.cache-limit.description',
		defaultMessage:
			'Keep up to this much unused content for future installs. Keeping more can save download time.',
	},
	limitUnit: {
		id: 'app.settings.resource-management.store.cache-limit.unit',
		defaultMessage: 'GiB',
	},
	cleared: {
		id: 'app.settings.resource-management.store.cleared',
		defaultMessage: 'Freed {size} of disk space.',
	},
	nothingToClear: {
		id: 'app.settings.resource-management.store.nothing-to-clear',
		defaultMessage: 'No unused content to clear.',
	},
})

const GIBIBYTE = 1024 ** 3

const UsageTag = Query.Tag('settings/store-usage')

/** What the content store takes on disk, and how much unused content it keeps. */
class GetStoreUsage extends Query.Service<GetStoreUsage>()('settings/GetStoreUsage', {
	args: {},
	success: StoreUsage,
	error: Schema.String,
	tags: [UsageTag],
	staleTime: '0 millis',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => () => engine.GetStoreUsage().pipe(Effect.mapError((error) => error.message)),
		),
	)
}

/** Deletes cached files no instance uses, and answers the bytes freed. */
class CleanStore extends Command.Service<CleanStore>()('settings/CleanStore', {
	args: {},
	success: Schema.Number,
	error: Schema.String,
	invalidates: () => [UsageTag],
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) => () => engine.CleanStore().pipe(Effect.mapError((error) => error.message)),
		),
	)
}

class SetStoreCacheLimit extends Command.Service<SetStoreCacheLimit>()(
	'settings/SetStoreCacheLimit',
	{
		args: { bytes: Schema.Number },
		success: Schema.Void,
		error: Schema.String,
		invalidates: () => [UsageTag],
	},
) {
	static readonly layer = this.toLayer(
		Effect.map(
			Engine,
			(engine) =>
				({ bytes }) =>
					engine.SetStoreCacheLimit({ bytes }).pipe(Effect.mapError((error) => error.message)),
		),
	)
}

const Message = UiSchema.TaggedEnum({
	ClickedClear: {},
	Cleared: { bytes: Schema.Number },
	TypedLimit: { value: Schema.String },
	CommittedLimit: {},
	SavedLimit: {},
	Failed: { detail: Schema.String },
})

/**
 * The content store in Resources: what it takes on disk, split by what is unique, shared and
 * unused, a way to clear the unused, and how much unused content it keeps for later installs.
 */
export const ContentStorage = Html.component({
	name: 'ContentStorage',
	model: Schema.Struct({
		/** The limit as typed, in GiB, until it saves. */
		limit: Schema.NullOr(Schema.String),
		clearing: Schema.Boolean,
		/** What the last clear freed. */
		cleared: Schema.NullOr(Schema.Number),
	}),
	message: Message,
	reads: { intl: I18n },
	queries: { usage: { query: GetStoreUsage, args: () => ({}) } },
})
	.make({
		init: () => ({ limit: null, clearing: false, cleared: null }),
		subscriptions: ({ queries: { usage } }) => [
			AsyncResult.isFailure(usage) &&
				Subscription.make('failed-load', causeMessage(usage.cause), (detail) =>
					Stream.make(Message.Failed({ detail })),
				),
		],
		update: {
			ClickedClear: ($) =>
				$.evolve({ clearing: () => true, cleared: () => null }).run(
					CleanStore.make().pipe(
						Command.match({
							onSuccess: (bytes) => Message.Cleared({ bytes }),
							onFailure: (detail) => Message.Failed({ detail }),
						}),
					),
				),
			Cleared: ($, { bytes }) => $.evolve({ clearing: () => false, cleared: () => bytes }),
			TypedLimit: ($, { value }) => $.evolve({ limit: () => value }),
			CommittedLimit: ($) => {
				const bytes = Math.round(Number($.model.limit) * GIBIBYTE)
				if (
					$.model.limit === null ||
					$.model.limit === '' ||
					!Number.isSafeInteger(bytes) ||
					bytes < 0
				)
					return $.evolve({ limit: () => null })
				return $.run(
					SetStoreCacheLimit.make({ bytes }).pipe(
						Command.match({
							onSuccess: () => Message.SavedLimit(),
							onFailure: (detail) => Message.Failed({ detail }),
						}),
					),
				)
			},
			// The usage takes seconds to read again, so the saved draft shows until it does.
			SavedLimit: ($) => $.model,
			Failed: ($, { detail }) =>
				$.evolve({ clearing: () => false, limit: () => null }).send(
					Notifications,
					NotificationChange.Added({
						notification: {
							title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
							text: detail,
							type: 'error',
						},
					}),
				),
		},
		view: (h, model) => {
			const t = h.reads.intl.formatMessage
			const formatBytes = useFormatBytes(h.reads.intl)
			const usage = h.queries.usage
			// The section hides when the engine can't read the store, as the old App's did.
			const value = AsyncResult.getOrElse(usage, () => null)
			if (value === null && AsyncResult.isFailure(usage)) return h.div
			const busy = model.clearing || h.isRunning(SetStoreCacheLimit)
			const total = value === null ? 0 : value.uniqueBytes + value.privateCopyBytes
			const segments =
				value === null
					? []
					: [
							{
								id: 'unique',
								label: t(contentStorageMessages.unique),
								value: Math.max(0, total - value.unusedCacheBytes - value.sharedBytes),
								color: 'bg-blue',
							},
							{
								id: 'shared',
								label: t(contentStorageMessages.shared),
								value: value.sharedBytes,
								color: 'bg-purple',
							},
							{
								id: 'unused',
								label: t(contentStorageMessages.unused),
								value: value.unusedCacheBytes,
								color: 'bg-gray',
							},
						].map((segment) => ({ ...segment, display: formatBytes(segment.value, 1) }))
			const limit = model.limit ?? (value === null ? '' : String(value.cacheLimitBytes / GIBIBYTE))
			return SettingsCard(h, {
				children: [
					SettingsRow(h, {
						id: 'content-storage',
						title: t(contentStorageMessages.title),
						description: t(contentStorageMessages.description),
						info: t(contentStorageMessages.legend),
						control: h.span
							.class('font-semibold tabular-nums text-contrast')
							.attr('aria-live', 'polite')
							.children(
								value === null
									? t(contentStorageMessages.calculating)
									: t(contentStorageMessages.stored, { size: formatBytes(total, 1) }),
							),
						children: [
							value === null
								? h.div
										.class('h-3.5 overflow-hidden rounded-full bg-surface-4')
										.attr('aria-hidden', 'true')
										.children(h.div.class('h-full rounded-full bg-[var(--color-base)] opacity-50'))
								: SegmentedBar(h, { segments, legend: true }),
							h.div.class('flex flex-wrap items-center gap-3').children(
								Tooltip(h, {
									key: 'clear',
									text: t(contentStorageMessages.clearDescription),
									delay: 0,
									trigger: Button(h, {
										type: 'colored',
										color: 'red',
										nativeType: 'button',
										disabled: busy || value === null || value.unusedCacheBytes === 0,
										loading: model.clearing,
									})
										.on('click', Message.ClickedClear())
										.children(
											(model.clearing ? LoaderCircleIcon(h) : TrashIcon(h)).attr(
												'aria-hidden',
												'true',
											),
											t(
												model.clearing
													? contentStorageMessages.clearing
													: contentStorageMessages.clear,
											),
										),
								}),
								h.span
									.class('text-sm text-green')
									.attr('aria-live', 'polite')
									.children(
										model.cleared !== null &&
											(model.cleared > 0
												? t(contentStorageMessages.cleared, { size: formatBytes(model.cleared, 1) })
												: t(contentStorageMessages.nothingToClear)),
									),
							),
						],
					}),
					SettingsRow(h, {
						id: 'store-cache-limit',
						title: t(contentStorageMessages.limit),
						description: t(contentStorageMessages.limitDescription),
						control: Input(h, {
							id: 'store-cache-limit',
							type: 'number',
							min: 0,
							step: 0.5,
							value: limit,
							disabled: busy || value === null,
							wrapperClass: 'w-40',
							inputAttrs: { 'aria-labelledby': 'store-cache-limit-label' },
							trailing: [
								h.span
									.class('text-sm text-secondary')
									.children(t(contentStorageMessages.limitUnit)),
							],
							onInput: (typed) => Message.TypedLimit({ value: String(typed ?? '') }),
							input: (input) => input.on('change', Message.CommittedLimit()),
						}),
					}),
				],
			})
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(GetStoreUsage.layer, CleanStore.layer, SetStoreCacheLimit.layer),
		),
	)
