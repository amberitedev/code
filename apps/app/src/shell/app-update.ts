import './app-update.css'

import { Desktop } from '@amberite/client-runtime/desktop'
import { GetAppInfo, WatchAppUpdate } from '@amberite/client-runtime/queries/desktop'
import type { AppUpdate } from '@amberite/contracts/host'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import {
	PopupNotification,
	StandardPopup,
} from '@amberite/ui/components/nav/PopupNotificationPanel'
import { AnimateWidth } from '@amberite/ui/composables/animated-size'
import { useFormatBytes } from '@amberite/ui/composables/format-bytes'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { KeyValueStore } from 'effect/persistence'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const messages = defineMessages({
	update: { id: 'app.action-bar.update', defaultMessage: 'Update' },
	downloadingUpdate: {
		id: 'app.action-bar.downloading-update',
		defaultMessage: 'Downloading update',
	},
	reloadToUpdate: { id: 'app.action-bar.reload-to-update', defaultMessage: 'Reload to update' },
	updateAvailable: { id: 'app.update-popup.title', defaultMessage: 'Update available' },
	downloadComplete: {
		id: 'app.update-popup.download-complete',
		defaultMessage: 'Download complete',
	},
	meteredText: {
		id: 'app.update-popup.body.metered',
		defaultMessage:
			"Amberite v{version} is available now! Since you're on a metered network, we didn't automatically download it.",
	},
	downloadedText: {
		id: 'app.update-popup.body.download-complete',
		defaultMessage:
			'Amberite v{version} has finished downloading. Reload to update now, or automatically when you close Amberite.',
	},
	reload: { id: 'app.update-popup.reload', defaultMessage: 'Reload to update' },
	download: { id: 'app.update-popup.download', defaultMessage: 'Download ({size})' },
	restarting: { id: 'app.restarting', defaultMessage: 'Restarting...' },
})

/** An update waiting for the user, by its version and what they can do with it. */
const Prompt = Schema.Struct({
	version: Schema.String,
	stage: Schema.Literals(['Available', 'Downloaded']),
})
type Prompt = typeof Prompt.Type

const Message = UiSchema.TaggedEnum({
	ClickedDownload: {},
	ClickedRestart: {},
	FoundNetwork: { metered: Schema.Boolean },
	/** The update waited a day in the title bar, so its popup shows. */
	WaitedLong: { prompt: Prompt },
	DismissedPopup: {},
	Failed: { detail: Schema.String },
	Done: {},
})

export class DownloadUpdate extends Command.Service<DownloadUpdate>()('app/DownloadUpdate', {
	success: Message,
	mode: 'switch',
}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () =>
				desktop.DownloadUpdate().pipe(
					Effect.as(Message.Done()),
					Effect.catch((error) => Effect.succeed(Message.Failed({ detail: error.message }))),
				),
		),
	)
}

/** Restarts the App, once "Restarting..." had time to show. */
export class RestartApp extends Command.Service<RestartApp>()('app/RestartApp', {}) {
	static readonly layer = this.toLayer(
		Effect.map(
			Desktop,
			(desktop) => () => desktop.RestartApp().pipe(Effect.delay('250 millis'), Effect.orDie),
		),
	)
}

/**
 * Looks for an update now and every five minutes, and downloads one it finds unless the network
 * is metered: then the pill waits for the user. A check that fails waits for the next. Answers
 * whether the network was metered when it found one.
 */
const updateChecks = Stream.unwrap(
	Effect.map(Desktop, (desktop) => {
		const check = desktop.CheckForUpdate().pipe(
			Effect.andThen(Stream.runHead(desktop.WatchAppUpdate())),
			Effect.andThen((update) =>
				Option.isSome(update) && update.value._tag === 'Available'
					? Effect.asSome(desktop.CheckNetworkMetered())
					: Effect.succeedNone,
			),
			Effect.catch((error) =>
				Effect.as(Effect.logWarning('Could not check for an update', error), Option.none()),
			),
		)
		const download = desktop
			.DownloadUpdate()
			.pipe(Effect.catch((error) => Effect.logWarning('Could not download the update', error)))
		return Stream.fromEffectSchedule(check, Schedule.spaced('5 minutes')).pipe(
			Stream.flatMap((metered) =>
				Option.match(metered, {
					onNone: () => Stream.empty,
					onSome: (metered) =>
						Stream.concat(
							Stream.make(Message.FoundNetwork({ metered })),
							metered ? Stream.empty : Stream.drain(Stream.fromEffect(download)),
						),
				}),
			),
		)
	}),
)

const PROMPT_KEY = 'app-update-prompt'
const promptStore = Effect.map(KeyValueStore.KeyValueStore, (store) =>
	KeyValueStore.toSchemaStore(
		store,
		Schema.Struct({ ...Prompt.fields, since: Schema.Number, shown: Schema.Boolean }),
	),
)
const DAY = 24 * 60 * 60 * 1000

/** Answers once, a day after the update started waiting, counting across restarts. */
const waitedLong = (prompt: Prompt) =>
	Stream.fromEffect(
		Effect.gen(function* () {
			const store = yield* promptStore
			const now = yield* Clock.currentTimeMillis
			const saved = Option.getOrNull(yield* store.get(PROMPT_KEY))
			const known =
				saved?.version === prompt.version && saved.stage === prompt.stage
					? saved
					: { ...prompt, since: now, shown: false }
			if (known.shown) return Option.none()
			yield* store.set(PROMPT_KEY, known)
			yield* Effect.sleep(Math.max(0, known.since + DAY - now))
			yield* store.set(PROMPT_KEY, { ...known, shown: true })
			return Option.some(Message.WaitedLong({ prompt }))
		}),
	).pipe(
		Stream.flatMap(
			Option.match({ onNone: () => Stream.empty, onSome: (message) => Stream.make(message) }),
		),
		Stream.catch((error) =>
			Stream.drain(
				Stream.fromEffect(Effect.logWarning('Could not remember the update popup', error)),
			),
		),
	)

const promptOf = (update: AppUpdate, metered: boolean | null): Prompt | null =>
	update._tag === 'Downloaded' || (update._tag === 'Available' && metered === true)
		? { version: update.version, stage: update._tag }
		: null

/**
 * The title bar's update pill: download an update the App found, its progress, then restart to
 * install it. It also runs the App's update checks.
 */
export const UpdateButtonNoDeps = Html.component({
	name: 'UpdateButton',
	model: Schema.Struct({
		/** Null until an update was found. Off a metered network, one downloads without asking. */
		metered: Schema.NullOr(Schema.Boolean),
		popup: Schema.NullOr(Prompt),
		restarting: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
	queries: {
		update: { query: WatchAppUpdate, args: () => ({}) },
		info: { query: GetAppInfo, args: () => ({}) },
	},
}).make({
	init: () => ({ metered: null, popup: null, restarting: false }),
	update: {
		ClickedDownload: ($) => $.evolve({ popup: null }).run(DownloadUpdate.make()),
		ClickedRestart: ($) =>
			$.evolve({ popup: null, restarting: true }).run(RestartApp.make().pipe(Command.asNoop)),
		FoundNetwork: ($, { metered }) => $.evolve({ metered }),
		WaitedLong: ($, { prompt }) => $.evolve({ popup: prompt }),
		DismissedPopup: ($) => $.evolve({ popup: null }),
		Failed: ($, { detail }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: {
						title: $.reads.intl.formatMessage(commonMessages.errorNotificationTitle),
						text: detail,
						type: 'error',
					},
				}),
			),
		Done: ($) => $.model,
	},
	subscriptions: ({ model, queries }) => {
		const prompt = AsyncResult.isSuccess(queries.update)
			? promptOf(queries.update.value, model.metered)
			: null
		return [
			AsyncResult.isSuccess(queries.info) &&
				queries.info.value.updatesEnabled &&
				Subscription.make('update-checks', updateChecks),
			prompt !== null &&
				Subscription.make('waiting', [prompt.version, prompt.stage], () => waitedLong(prompt)),
		]
	},
	view: (h, { metered, popup, restarting }) => {
		const intl = h.reads.intl
		if (restarting)
			return h.div
				.class(
					'restarting-overlay inset-0 fixed bg-black/80 backdrop-blur z-[200] flex items-center justify-center',
				)
				.attrs({ role: 'status', 'data-tauri-drag-region': '' })
				.children(
					h.span
						.class(
							'flex items-center gap-4 text-contrast font-semibold text-xl select-none cursor-default',
						)
						.attr('data-tauri-drag-region', '')
						.children(
							RefreshCwIcon(h).class('w-6 h-6').attr('data-tauri-drag-region', ''),
							intl.formatMessage(messages.restarting),
						),
				)
		const update = h.queries.update
		if (
			!AsyncResult.isSuccess(update) ||
			update.value._tag === 'UpToDate' ||
			(update.value._tag !== 'Downloaded' && metered !== true)
		) {
			return h.div.class('contents')
		}
		const state = update.value
		// One button across the states, so its width glides from one label to the next.
		const pill = Button(h, { type: 'outlined', disabled: state._tag === 'Downloading' })
			.class(
				'!h-[34px] text-sm !text-brand !shadow-[inset_0_0_0_1px_var(--color-brand)] !transition-[opacity,transform,background-color,color,filter] !duration-200 ease-out hover:!bg-brand hover:!text-[var(--color-accent-contrast)] focus-visible:!bg-brand focus-visible:!text-[var(--color-accent-contrast)] [&>svg]:!text-inherit',
				state._tag === 'Downloaded' && 'update-ready',
			)
			.onMount(AnimateWidth({}))
		const button = () => {
			switch (state._tag) {
				case 'Available':
					return pill
						.on('click', Message.ClickedDownload())
						.children(DownloadIcon(h), intl.formatMessage(messages.update))
				case 'Downloading':
					return pill
						.attr('aria-busy', 'true')
						.children(
							DownloadIcon(h),
							h.span.children(
								`${intl.formatMessage(messages.downloadingUpdate)} `,
								h.span
									.class('inline-block w-[3ch] text-right tabular-nums')
									.children(`${Math.trunc(state.progress * 100)}%`),
							),
						)
				case 'Downloaded':
					return pill
						.on('click', Message.ClickedRestart())
						.children(RefreshCwIcon(h), intl.formatMessage(messages.reloadToUpdate))
			}
		}
		const prompt = promptOf(state, metered)
		const waiting =
			popup !== null && popup.version === prompt?.version && popup.stage === prompt.stage
		return h.div.class('contents').children(
			button(),
			waiting &&
				state._tag !== 'Downloading' &&
				PopupNotification(h)
					.key(`${state._tag}:${state.version}`)
					.children(
						state._tag === 'Downloaded'
							? StandardPopup(h, {
									intl,
									type: 'success',
									title: intl.formatMessage(messages.downloadComplete),
									text: intl.formatMessage(messages.downloadedText, { version: state.version }),
									buttons: [
										{
											label: intl.formatMessage(messages.reload),
											onClick: Message.ClickedRestart(),
										},
									],
									onDismiss: Message.DismissedPopup(),
								})
							: StandardPopup(h, {
									intl,
									type: 'info',
									title: intl.formatMessage(messages.updateAvailable),
									text: intl.formatMessage(messages.meteredText, { version: state.version }),
									buttons: [
										{
											label: intl.formatMessage(messages.download, {
												size: useFormatBytes(intl)(state.size ?? 0),
											}),
											onClick: Message.ClickedDownload(),
										},
									],
									onDismiss: Message.DismissedPopup(),
								}),
					),
		)
	},
})

export const UpdateButton = UpdateButtonNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WatchAppUpdate.layer, GetAppInfo.layer, DownloadUpdate.layer, RestartApp.layer),
	),
)
