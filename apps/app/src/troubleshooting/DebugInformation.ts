import { Button } from '@amberite/ui/components/base/buttons/Button'
import { Collapsible } from '@amberite/ui/components/base/Collapsible'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import DropdownIcon from '@modrinth/assets/icons/dropdown.svg?view'
import TextSearchIcon from '@modrinth/assets/icons/text-search.svg?view'
import WrenchIcon from '@modrinth/assets/icons/wrench.svg?view'
import * as Effect from 'effect/Effect'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Command, Component, Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InspectDetails } from './inspect-details.ts'

const messages = defineMessages({
	inspect: { id: 'app.error.inspect-debug-info', defaultMessage: 'Inspect debug info' },
	copied: { id: 'app.error.copied-debug-info', defaultMessage: 'Copied' },
})

const Message = UiSchema.TaggedEnum({
	Toggled: {},
	ClickedInspect: {},
	Copied: {},
	FailedCopy: {},
	ForgotCopy: {},
})

/** The fold-out at the end of an error popup: the raw error, and a button that copies a link to it. */
const DebugInformationNoDeps = Html.component({
	name: 'DebugInformation',
	props: Schema.Struct({ text: Schema.String, open: Schema.Boolean }),
	model: Schema.Struct({ collapsed: Schema.Boolean, copied: Schema.Boolean }),
	message: Message,
	reads: { intl: I18n },
}).make({
	init: ($) => ({ collapsed: !$.props.open, copied: false }),
	subscriptions: ({ model }) => [
		model.copied &&
			Subscription.make('copied', null, () =>
				Stream.fromEffect(Effect.as(Effect.sleep('3 seconds'), Message.ForgotCopy())),
			),
	],
	update: {
		Toggled: ($) => $.evolve({ collapsed: !$.model.collapsed }),
		ClickedInspect: ($) =>
			$.run(
				InspectDetails.make({ details: $.props.text }).pipe(
					Command.match({
						onSuccess: () => Message.Copied(),
						onFailure: () => Message.FailedCopy(),
					}),
				),
			),
		Copied: ($) => $.evolve({ copied: true }),
		FailedCopy: ($) => $.model,
		ForgotCopy: ($) => $.evolve({ copied: false }),
	},
	view: (h, { collapsed, copied }) =>
		h.div.class('flex flex-col gap-2').children(
			h.div.class('h-px w-full bg-surface-5'),
			h.div.class('overflow-clip').children(
				h.button
					.attrs({ type: 'button', 'aria-expanded': collapsed ? 'false' : 'true' })
					.class(
						'flex w-full cursor-pointer items-center justify-between border-0 bg-transparent py-4',
					)
					.on('click', Message.Toggled())
					.children(
						h.span
							.class('m-0 flex items-center gap-2 font-extrabold text-contrast')
							.children(WrenchIcon(h).class('size-4'), 'Debug information'),
						DropdownIcon(h).class(
							'size-5 text-secondary transition-transform',
							!collapsed && 'rotate-180',
						),
					),
				Collapsible(h, {
					key: 'details',
					props: { collapsed },
					slots: {
						body: h.div
							.class('flex max-w-full flex-col gap-3 rounded-2xl bg-surface-2 p-3 text-xs')
							.children(
								h.div
									.class('m-0 overflow-auto p-0 font-mono text-sm break-words')
									.children(h.props.text),
								Button(h, {
									type: 'outlined',
									size: 'xs',
									disabled: copied || h.isRunning(InspectDetails),
								})
									.class('w-fit')
									.on('click', Message.ClickedInspect())
									.children(
										copied ? CheckIcon(h) : TextSearchIcon(h),
										h.reads.intl.formatMessage(copied ? messages.copied : messages.inspect),
									),
							),
					},
				}),
			),
		),
})

export const DebugInformation = DebugInformationNoDeps.pipe(
	Component.provide(InspectDetails.layer),
)
