import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { Command, Renderer, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { origin } from '../lib/site.ts'

const Label = Schema.Literals(['Copy', 'Copied', 'Selected'])

const Message = UiSchema.TaggedEnum({
	ClickedCopy: {},
	FinishedCopy: { label: Label },
	ShowedResult: {},
})

const Code = Html.ref('InstallCommandCode', 'code')

/** A browser may refuse the write or have no clipboard, so the command is selected instead, ready for Ctrl+C. */
const CopyOrSelect = Command.make(
	'CopyOrSelect',
	{ args: { text: Schema.String } },
	Effect.fnUntraced(function* ({ text }) {
		const copied = yield* Effect.tryPromise({
			try: () => navigator.clipboard.writeText(text),
			catch: () => 'refused' as const,
		}).pipe(Effect.isSuccess)
		if (copied) return Message.FinishedCopy({ label: 'Copied' })
		const code = yield* Renderer.Refs.use((refs) => refs.lookup(Code))
		if (Option.isSome(code)) document.getSelection()?.selectAllChildren(code.value)
		return Message.FinishedCopy({ label: 'Selected' })
	}),
)

const ShowResult = Command.make('ShowResult', { mode: 'switch' }, () =>
	Effect.sleep('1500 millis').pipe(Effect.as(Message.ShowedResult())),
)

/** A shell command with a copy button: the Core's install command, unless it is given another. */
export const InstallCommand = Html.component({
	name: 'InstallCommand',
	props: Schema.Struct({ command: Schema.optional(Schema.String) }),
	model: Schema.Struct({ label: Label }),
	message: Message,
}).make({
	init: () => ({ label: 'Copy' }),
	update: {
		ClickedCopy: ($) => $.run(CopyOrSelect.make({ text: textOf($.props) })),
		FinishedCopy: ($, { label }) => $.evolve({ label }).run(ShowResult.make({})),
		ShowedResult: ($) => $.evolve({ label: 'Copy' }),
	},
	view: (h, { label }) =>
		h.div
			.class('command')
			.children(
				h.code
					.ref(Code)
					.attr('tabindex', '0')
					.children(h.span.attr('aria-hidden', 'true').children('$ '), textOf(h.props)),
				h.button
					.attr('type', 'button')
					.class('label')
					.on('click', Message.ClickedCopy())
					.children(label),
			),
})

const textOf = (props: { readonly command?: string | undefined }) =>
	props.command ?? `curl -fsSL ${origin}/install | sh`
