import { Engine } from '@amberite/client-runtime/engine'
import { StoreUsage } from '@amberite/contracts/engine'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Input } from '@amberite/ui/components/base/inputs/Input'
import { SegmentedBar } from '@amberite/ui/components/base/SegmentedBar'
import { Tooltip } from '@amberite/ui/components/floating/Tooltip'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { defineMessages } from '@amberite/ui/composables/i18n'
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

const messages = defineMessages({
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
								label: t(messages.unique),
								value: Math.max(0, total - value.unusedCacheBytes - value.sharedBytes),
								color: 'bg-blue',
							},
							{
								id: 'shared',
								label: t(messages.shared),
								value: value.sharedBytes,
								color: 'bg-purple',
							},
							{
								id: 'unused',
								label: t(messages.unused),
								value: value.unusedCacheBytes,
								color: 'bg-gray',
							},
						].map((segment) => ({ ...segment, display: formatBytes(segment.value, 1) }))
			const limit = model.limit ?? (value === null ? '' : String(value.cacheLimitBytes / GIBIBYTE))
			return h.section
				.class('@container flex flex-col gap-4')
				.attr('aria-labelledby', 'content-storage-title')
				.children(
					h.div.class('flex flex-col gap-1').children(
						h.div.class('flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1').children(
							h.h2
								.id('content-storage-title')
								.class('m-0 text-lg font-semibold text-contrast')
								.children(t(messages.title)),
							h.span
								.class('font-semibold tabular-nums text-contrast')
								.attr('aria-live', 'polite')
								.children(
									value === null
										? t(messages.calculating)
										: t(messages.stored, { size: formatBytes(total, 1) }),
								),
						),
						h.p.class('m-0 text-secondary').children(t(messages.description)),
					),
					value === null
						? h.div
								.class('h-3.5 overflow-hidden rounded-full bg-surface-4')
								.attr('aria-hidden', 'true')
								.children(h.div.class('h-full rounded-full bg-[var(--color-base)] opacity-50'))
						: SegmentedBar(h, { segments, legend: true }),
					h.div.class('flex flex-wrap items-center gap-2').children(
						Tooltip(h, {
							key: 'clear',
							text: t(messages.clearDescription),
							trigger: Button(h, {
								type: 'colored',
								color: 'red',
								nativeType: 'button',
								disabled: busy || value === null || value.unusedCacheBytes === 0,
								loading: model.clearing,
							})
								.on('click', Message.ClickedClear())
								.children(
									(model.clearing ? LoaderCircleIcon(h) : TrashIcon(h)).attr('aria-hidden', 'true'),
									t(model.clearing ? messages.clearing : messages.clear),
								),
						}),
					),
					h.div
						.class('empty:hidden')
						.attr('aria-live', 'polite')
						.children(
							model.cleared !== null &&
								h.p
									.class('m-0 text-sm text-green')
									.children(
										model.cleared > 0
											? t(messages.cleared, { size: formatBytes(model.cleared, 1) })
											: t(messages.nothingToClear),
									),
						),
					h.div.class('flex flex-col gap-4 @lg:flex-row @lg:items-center').children(
						h.div
							.class('flex min-w-0 flex-1 flex-col gap-1')
							.children(
								h.h3
									.class('m-0 text-lg font-semibold text-contrast')
									.children(h.label.attr('for', 'store-cache-limit').children(t(messages.limit))),
								h.p
									.id('store-cache-limit-description')
									.class('m-0')
									.children(t(messages.limitDescription)),
							),
						Input(h, {
							id: 'store-cache-limit',
							type: 'number',
							min: 0,
							step: 0.5,
							value: limit,
							disabled: busy || value === null,
							wrapperClass: 'w-full shrink-0 @lg:w-[42%]',
							inputAttrs: { 'aria-describedby': 'store-cache-limit-description' },
							trailing: [h.span.class('text-sm text-secondary').children(t(messages.limitUnit))],
							onInput: (typed) => Message.TypedLimit({ value: String(typed ?? '') }),
							input: (input) => input.on('change', Message.CommittedLimit()),
						}),
					),
					h.hr.class('m-0 w-full border-0 border-t border-solid border-surface-5'),
				)
		},
	})
	.pipe(
		Component.provide(
			Layer.mergeAll(GetStoreUsage.layer, CleanStore.layer, SetStoreCacheLimit.layer),
		),
	)
