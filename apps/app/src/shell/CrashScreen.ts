import { GetAppInfo } from '@amberite/client-runtime/queries/desktop'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import UndoIcon from '@modrinth/assets/icons/undo.svg?view'
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Layer from 'effect/Layer'
import * as AsyncResult from 'effect/reactivity/AsyncResult'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { causeMessage } from '../causeMessage.ts'
import { CopyText } from '../CopyText.ts'

/** Loads the whole App again. */
class Reload extends Command.Service<Reload>()('shell/Reload', {}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() => Effect.sync(() => globalThis.location.reload())),
	)
}

const Message = UiSchema.TaggedEnum({
	ClickedRetry: {},
	ClickedReload: {},
	ClickedCopy: { report: Schema.String },
	Copied: {},
	ForgotCopy: {},
})

/**
 * Fills a page's place when it breaks, or the window when the App itself does, instead of leaving it
 * blank. Its words are plain English: it also shows when what holds the translations is what broke.
 */
export const CrashScreen = Html.component({
	name: 'CrashScreen',
	props: Schema.Struct({
		message: Schema.String,
		route: Schema.String,
		/** What broke, whole. */
		detail: Schema.String,
		/** Only a page can be built again without a reload. */
		canRetry: Schema.Boolean,
	}),
	model: Schema.Struct({ copied: Schema.Boolean }),
	message: Message,
	events: UiSchema.TaggedEnum({ Retried: {} }),
	queries: { info: { query: GetAppInfo, args: () => ({}) } },
})
	.make({
		init: () => ({ copied: false }),
		subscriptions: ({ model }) => [
			model.copied &&
				Subscription.make('copied', null, () =>
					Stream.fromEffect(Effect.as(Effect.sleep('3 seconds'), Message.ForgotCopy())),
				),
		],
		update: {
			ClickedRetry: ($) => $.emit({ _tag: 'Retried' }),
			ClickedReload: ($) => $.run(Reload.make().pipe(Command.asNoop)),
			ClickedCopy: ($, { report }) =>
				$.run(CopyText.make({ text: report }).pipe(Command.map(() => Message.Copied()))),
			Copied: ($) => $.evolve({ copied: true }),
			ForgotCopy: ($) => $.evolve({ copied: false }),
		},
		view: (h, { copied }) => {
			const { message, route, detail, canRetry } = h.props
			const { info } = h.queries
			const version = AsyncResult.isSuccess(info) ? info.value.version : 'unknown'
			const report = [`Amberite ${version}`, `Route: ${route}`, detail].join('\n')
			return h.div
				.class(
					'inset-0 flex flex-col justify-center gap-4 overflow-auto p-10',
					canRetry ? 'absolute bg-bg text-contrast' : 'fixed z-[9999] bg-black text-white',
				)
				.children(
					h.h1.class('m-0 text-2xl font-semibold').children('Something broke'),
					h.p.class('m-0 max-w-2xl break-words').children(message),
					h.div.class('flex flex-wrap gap-2').children(
						canRetry &&
							Button(h, { type: 'colored', color: 'brand' })
								.on('click', Message.ClickedRetry())
								.children(UndoIcon(h), 'Try again'),
						Button(h).on('click', Message.ClickedReload()).children(RefreshCwIcon(h), 'Reload'),
						Button(h)
							.on('click', Message.ClickedCopy({ report }))
							.children(copied ? CheckIcon(h) : CopyIcon(h), copied ? 'Copied' : 'Copy error'),
					),
					h.details
						.class('max-w-4xl')
						.children(
							h.summary.class('cursor-pointer select-none').children('Details'),
							h.pre
								.class('mt-2 max-h-80 overflow-auto whitespace-pre-wrap text-sm')
								.children(report),
						),
				)
		},
	})
	.pipe(Component.provide(Layer.mergeAll(GetAppInfo.layer, CopyText.layer, Reload.layer)))

/** What a crash screen says about the failure a `fallback` is given. */
export const crashOf = ({ cause }: AsyncResult.Failure<never, unknown>) => ({
	message: causeMessage(cause),
	detail: Cause.pretty(cause),
})

/** What shows in a page's place when it breaks, as the `fallback` of the component that draws it. */
export type PageFallback<M, R> = (
	failure: AsyncResult.Failure<never, unknown>,
) => View.Content<M, R>
