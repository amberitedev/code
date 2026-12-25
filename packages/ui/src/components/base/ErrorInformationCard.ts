import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import CopyIcon from '@modrinth/assets/icons/copy.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import { Command, UiSchema, type View } from 'effect/ui'
import { Html } from 'effect/ui/html'

import type { Icon } from '../../icons/Icon.ts'
import { Button } from './buttons/Button.ts'

const Message = UiSchema.TaggedEnum({ Clicked: {}, Copied: {}, ResetCopied: {} })

const CopyText = Command.make('CopyErrorText', { args: { text: Schema.String } }, ({ text }) =>
	Effect.promise(() => navigator.clipboard.writeText(text)).pipe(Effect.as(Message.Copied())),
)

const ResetCopied = Command.make('ResetErrorCopied', { mode: 'switch' }, () =>
	Effect.sleep('2 seconds').pipe(Effect.as(Message.ResetCopied())),
)

const CopyInformation = Html.component({
	name: 'CopyErrorInformation',
	props: Schema.Struct({ text: Schema.String }),
	model: Schema.Struct({ copied: Schema.Boolean }),
	message: Message,
}).make({
	init: () => ({ copied: false }),
	update: {
		Clicked: ($) => $.run(CopyText.make({ text: $.props.text })),
		Copied: ($) => $.evolve({ copied: true }).run(ResetCopied.make({})),
		ResetCopied: ($) => $.evolve({ copied: false }),
	},
	view: (h, { copied }) =>
		Button(h, { size: 'xl' })
			.class('flex-1')
			.on('click', Message.Clicked())
			.children(
				(copied ? CheckIcon : CopyIcon)(h)
					.key(copied ? 'check' : 'copy')
					.class('size-4')
					.attr('aria-hidden', 'true'),
				'Copy Information',
			),
})

/** A page's own error in the middle of it: an icon, what went wrong, and what to do about it. */
export const ErrorInformationCard = <M, R = never>(
	h: Html.H<M>,
	{
		icon,
		title,
		description,
		error,
		action,
	}: {
		readonly icon: Icon
		readonly title: string
		readonly description: string
		/** The error itself, in a box with a button that copies it. */
		readonly error?: { readonly label: string; readonly message: string } | undefined
		/** An `xl` button, which fills the card's width. */
		readonly action?: View.Content<M, R> | undefined
	},
) =>
	h.div
		.class('flex max-w-lg flex-col items-center rounded-3xl bg-bg-raised p-8 shadow-xl')
		.children(
			h.div
				.class('flex flex-col items-center text-center')
				.children(
					h.div
						.class('flex flex-col items-center gap-4')
						.children(
							h.div
								.class('grid place-content-center rounded-full bg-bg-orange p-4')
								.children(icon(h).class('size-12 text-orange').attr('aria-hidden', 'true')),
							h.h1.class('m-0 mb-2 w-fit text-4xl font-bold').children(title),
						),
					h.p.class('text-lg text-secondary').children(description),
				),
			error !== undefined &&
				h.div
					.class('my-4 w-full rounded-lg border border-solid border-divider bg-bg-raised')
					.children(
						h.div
							.class('flex flex-col gap-2 px-4 py-3')
							.children(
								h.span.class('font-medium text-secondary').children(error.label),
								h.div
									.class('w-full overflow-hidden rounded-lg bg-code-bg p-3')
									.children(
										h.code
											.class(
												'block w-full overflow-x-auto whitespace-pre-wrap break-words text-sm text-code-text',
											)
											.children(error.message),
									),
							),
					),
			(action !== undefined || error !== undefined) &&
				h.div.class('mt-4 flex !w-full flex-row gap-4 [&>*]:flex-1').children(
					action,
					error !== undefined &&
						CopyInformation(h, {
							key: 'copy',
							props: { text: `${error.label}: ${error.message}` },
						}),
				),
		)
