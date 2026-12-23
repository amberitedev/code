import './app-update.css'

import { Desktop } from '@amberite/client-runtime/desktop'
import { GetAppInfo, WatchAppUpdate } from '@amberite/client-runtime/queries/desktop'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { AnimateWidth } from '@amberite/ui/composables/animated-size'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { NotificationChange, Notifications } from '@amberite/ui/providers/notifications'
import DownloadIcon from '@modrinth/assets/icons/download.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schedule from 'effect/Schedule'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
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
})

const Message = UiSchema.TaggedEnum({
	ClickedDownload: {},
	ClickedRestart: {},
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

export class RestartApp extends Command.Service<RestartApp>()('app/RestartApp', {}) {
	static readonly layer = this.toLayer(
		Effect.map(Desktop, (desktop) => () => desktop.RestartApp().pipe(Effect.orDie)),
	)
}

/**
 * Looks for an update now and every five minutes, and downloads one it finds unless the network
 * is metered: then the pill waits for the user. A check that fails waits for the next.
 */
const updateChecks = Stream.unwrap(
	Effect.map(Desktop, (desktop) => {
		const check = desktop.CheckForUpdate().pipe(
			Effect.andThen(Stream.runHead(desktop.WatchAppUpdate())),
			Effect.andThen((update) =>
				Option.isSome(update) && update.value._tag === 'Available'
					? Effect.andThen(desktop.CheckNetworkMetered(), (metered) =>
							metered ? Effect.void : desktop.DownloadUpdate(),
						)
					: Effect.void,
			),
			Effect.catch((error) => Effect.logWarning('Could not check for an update', error)),
		)
		return Stream.fromEffect(Effect.repeat(check, Schedule.spaced('5 minutes')))
	}),
).pipe(Stream.drain)

/**
 * The title bar's update pill: download an update the App found, its progress, then restart to
 * install it. It also runs the App's update checks.
 */
export const UpdateButtonNoDeps = Html.component({
	name: 'UpdateButton',
	model: Schema.Null,
	message: Message,
	reads: { intl: I18n },
	queries: {
		update: { query: WatchAppUpdate, args: () => ({}) },
		info: { query: GetAppInfo, args: () => ({}) },
	},
}).make({
	init: () => null,
	update: {
		ClickedDownload: ($) => $.run(DownloadUpdate.make()),
		ClickedRestart: ($) => $.run(RestartApp.make().pipe(Command.asNoop)),
		Failed: ($, { detail }) =>
			$.send(
				Notifications,
				NotificationChange.Added({
					notification: { title: 'Could not download the update', text: detail, type: 'error' },
				}),
			),
		Done: ($) => $.model,
	},
	subscriptions: ({ queries }) => [
		Subscription.make(
			'update-checks',
			AsyncResult.isSuccess(queries.info) && queries.info.value.updatesEnabled,
			(enabled) => (enabled ? updateChecks : Stream.empty),
		),
	],
	view: (h) => {
		const intl = h.reads.intl
		const update = h.queries.update
		if (!AsyncResult.isSuccess(update) || update.value._tag === 'UpToDate') {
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
	},
})

export const UpdateButton = UpdateButtonNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WatchAppUpdate.layer, GetAppInfo.layer, DownloadUpdate.layer, RestartApp.layer),
	),
)
