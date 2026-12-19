import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { defineMessage } from '../../composables/i18n.ts'
import { I18n } from '../../providers/i18n.ts'

const copiedMessage = defineMessage({
	id: 'omorphia.component.copy.action.copy',
	defaultMessage: 'Copy code to clipboard',
})

const Message = UiSchema.TaggedEnum({ Clicked: {}, Copied: {}, ResetCopied: {} })

const CopyText = Command.make('CopyText', { args: { text: Schema.String } }, ({ text }) =>
	Effect.promise(() => navigator.clipboard.writeText(text)).pipe(Effect.as(Message.Copied())),
)

// Restarts on each copy, as the old cleared timeout did.
const ResetCopied = Command.make('ResetCopied', { mode: 'switch' }, () =>
	Effect.sleep('2 seconds').pipe(Effect.as(Message.ResetCopied())),
)

/** A monospace chip that copies `text` to the clipboard and shows a check for 2 seconds. */
export const CopyCode = Html.component({
	name: 'CopyCode',
	props: Schema.Struct({
		text: Schema.String,
		displayText: Schema.optional(Schema.String),
		class: Schema.optional(Schema.String),
	}),
	model: Schema.Struct({ copied: Schema.Boolean }),
	message: Message,
	reads: { intl: I18n },
}).make({
	init: () => ({ copied: false }),
	update: ($, message) =>
		Message.match(message, {
			Clicked: () => $.run(CopyText.make({ text: $.props.text })),
			Copied: () => $.evolve({ copied: true }).run(ResetCopied.make({})),
			ResetCopied: () => $.evolve({ copied: false }),
		}),
	view: (h, model) =>
		h.button
			.class(
				'rounded-lg border border-solid border-surface-5 bg-surface-2 text-xs !m-0 inline-flex w-fit select-text items-center gap-2 px-2 py-1 font-mono text-primary transition-[opacity,filter,transform,outline] duration-200 ease-in-out hover:brightness-[1.25] active:scale-95 motion-reduce:transition-none [&>svg]:h-[1em] [&>svg]:w-[1em]',
				h.props.class,
			)
			.attr('title', h.reads.intl.formatMessage(copiedMessage))
			.on('click', Message.Clicked())
			.children(
				h.span.children(h.props.displayText ?? h.props.text),
				model.copied ? CheckIcon(h).key('check') : CopyIcon(h).key('copy'),
			),
})
