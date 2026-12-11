import { Button } from '@amberite/effect-ui/components/base/buttons/Button'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import RefreshCwIcon from '@modrinth/assets/icons/refresh-cw.svg?view'
import UndoIcon from '@modrinth/assets/icons/undo.svg?view'
import { Effect, Schema } from 'effect'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

const Message = UiSchema.TaggedEnum({
	ClickedRetry: {},
	ClickedReload: {},
	ClickedCopy: {},
	CopiedReport: {},
	ClearedCopied: {},
})

const Events = UiSchema.TaggedEnum({ Retried: {} })

// The clipboard write starts inside the click, while it still has user activation. A refused
// write leaves the button as it was.
const Copy = Command.make('CopyCrashReport', { args: { report: Schema.String } }, ({ report }) =>
	Effect.tryPromise(() => navigator.clipboard.writeText(report)).pipe(
		Effect.match({ onSuccess: () => Message.CopiedReport(), onFailure: () => Component.noop }),
	),
)

const ClearCopied = Command.make('ClearCopied', {}, () =>
	Effect.sleep('3 seconds').pipe(Effect.as(Message.ClearedCopied())),
)

const Reload = Command.make('ReloadWindow', {}, () =>
	Effect.sync(() => window.location.reload()).pipe(Effect.as(Component.noop)),
)

/** What covers the App when a page cannot show. `Retried` builds the page again from scratch. */
export const CrashScreen = Html.component({
	name: 'CrashScreen',
	props: Schema.Struct({
		message: Schema.String,
		/** Everything needed to report the crash: version, route, source, and stack. */
		report: Schema.String,
	}),
	model: Schema.Struct({ copied: Schema.Boolean }),
	message: Message,
	events: Events,
}).make({
	init: () => ({ copied: false }),
	update: {
		ClickedRetry: ($) => $.emit(Events.Retried()),
		ClickedReload: ($) => $.run(Reload.make({})),
		ClickedCopy: ($) => $.run(Copy.make({ report: $.props.report })),
		CopiedReport: ($) => $.evolve({ copied: true }).run(ClearCopied.make({})),
		ClearedCopied: ($) => $.evolve({ copied: false }),
	},
	view: (h, { copied }) =>
		h.div
			.attr('data-crash-screen', '')
			.class(
				'fixed inset-0 z-[9999] flex flex-col justify-center gap-4 overflow-auto bg-black p-10 text-white',
			)
			.children(
				h.h1.class('m-0 text-2xl font-semibold').children('Something broke'),
				h.p.class('m-0 max-w-2xl break-words').children(h.props.message),
				h.div.class('flex flex-wrap gap-2').children(
					Button(h, { type: 'colored', color: 'brand' })
						.on('click', Message.ClickedRetry())
						.children(UndoIcon(h), ' Try again'),
					Button(h).on('click', Message.ClickedReload()).children(RefreshCwIcon(h), ' Reload'),
					Button(h)
						.on('click', Message.ClickedCopy())
						.children(copied ? CheckIcon(h) : CopyIcon(h), ` ${copied ? 'Copied' : 'Copy error'}`),
				),
				h.details
					.class('max-w-4xl')
					.children(
						h.summary.class('cursor-pointer select-none').children('Details'),
						h.pre
							.class('mt-2 max-h-80 overflow-auto whitespace-pre-wrap text-sm')
							.children(h.props.report),
					),
			),
})
