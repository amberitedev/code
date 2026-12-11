import { Teleport } from '@amberite/effect-ui/teleport'
import { Boot } from '@amberite/client-runtime/local'
import { Cause, Effect, Option, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Command, Component, Query, UiSchema, View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { CrashScreen } from './crash-screen.ts'

/** The App's version, for a crash report. Known from boot, so a crash never waits on a call. */
export class AppVersion extends Query.Service<AppVersion>()('crash/AppVersion', {
	success: Schema.String,
	staleTime: 'Infinity',
}) {
	static readonly layer = this.toLayer(
		Effect.map(Boot, (boot) => () => Effect.succeed(boot.version)),
	)
}

/** What a crash report says: the error's message, and everything needed to report it. */
export const crashReport = ({
	error,
	version,
	route,
	source,
}: {
	readonly error: unknown
	readonly version: string
	readonly route: string
	readonly source: string
}) => {
	const message = error instanceof Error ? error.message : String(error)
	return {
		message,
		report: [
			`Amberite ${version}`,
			`Route: ${route}`,
			`Source: ${source}`,
			error instanceof Error ? (error.stack ?? message) : message,
		].join('\n'),
	}
}

const Message = UiSchema.TaggedEnum({ Retried: {} })
const Events = UiSchema.TaggedEnum({ Retried: {} })

const Log = Command.make(
	'LogCrash',
	{ args: { source: Schema.String, error: Schema.Unknown } },
	({ source, error }) =>
		Effect.sync(() => console.error(`[crash] ${source}`, error)).pipe(Effect.as(Component.noop)),
)

/** The crash screen over the App, for a page that cannot show. `crashablePage` renders it. */
export const PageCrash = Html.component({
	name: 'PageCrash',
	props: Schema.Struct({ error: Schema.Unknown, route: Schema.String }),
	model: Schema.Null,
	message: Message,
	events: Events,
	queries: { version: { query: AppVersion, args: () => ({}) } },
}).make({
	init: ($) => $.set(null).run(Log.make({ source: 'page', error: $.props.error })),
	update: { Retried: ($) => $.emit(Events.Retried()) },
	view: (h) => {
		const version = AsyncResult.isFailure(h.queries.version)
			? Option.some('unknown')
			: AsyncResult.value(h.queries.version)
		// Mounted on its own root at the end of `body`, as the old screen was.
		return h.span
			.attr('hidden', '')
			.onMount(Teleport({ to: 'body' }))
			.children(
				Option.isSome(version) &&
					h.div.attr('data-v-app', '').children(
						CrashScreen(h, {
							props: crashReport({
								error: h.props.error,
								version: version.value,
								route: h.props.route,
								source: 'page',
							}),
							onEmit: { Retried: () => Message.Retried() },
						}),
					),
			)
	},
})

/**
 * The options a lazy page takes, `ServersPage(h, crashablePage(h, {...}))`: the old crash screen's
 * `installCrashScreen`. A page that fails or does not load shows the crash screen, whose "Try
 * again" sends `retried`. The owner bumps `generation` on it, which keys the page, so it is built
 * again from scratch.
 */
export const crashablePage = <M>(
	h: Html.H<M>,
	{
		generation,
		route,
		retried,
	}: { readonly generation: number; readonly route: string; readonly retried: M },
) => ({
	key: String(generation),
	fallback: (result: Component.Lazy.Result) =>
		result._tag === 'Failure'
			? PageCrash(h, {
					props: { error: Cause.squash(result.cause), route },
					onEmit: { Retried: () => retried },
				})
			: View.text(''),
})
