import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import CheckIcon from '@modrinth/assets/icons/check.svg?view'
import CircleAlertIcon from '@modrinth/assets/icons/circle-alert.svg?view'
import PowerOffIcon from '@modrinth/assets/icons/power-off.svg?view'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { Subscription, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InlineBackup, Installed } from './InlineBackup.ts'

const messages = defineMessages({
	header: {
		id: 'installation-settings.incompatible-content.header',
		defaultMessage: 'Incompatible content installed',
	},
	loaderTitle: {
		id: 'installation-settings.incompatible-content.loader-change-title',
		defaultMessage: 'Changing loaders is destructive',
	},
	loaderBody: {
		id: 'installation-settings.incompatible-content.loader-change-body',
		defaultMessage:
			'When changing the loader, all installed content will be disabled. We recommend resetting your server instead.',
	},
	versionTitle: {
		id: 'installation-settings.incompatible-content.game-version-warning-title',
		defaultMessage: 'Incompatibility warning',
	},
	versionBody: {
		id: 'installation-settings.incompatible-content.game-version-keep-body',
		defaultMessage:
			'Some installed content may not work on the new game version. You can disable what is incompatible, or keep everything on and update it yourself in the Content tab.',
	},
	changeLoader: {
		id: 'installation-settings.incompatible-content.change-loader-button',
		defaultMessage: 'Change loader',
	},
	keep: {
		id: 'installation-settings.incompatible-content.keep-button',
		defaultMessage: 'Keep content on',
	},
	disableConflicts: {
		id: 'installation-settings.incompatible-content.disable-conflicts-button',
		defaultMessage: 'Disable conflicts',
	},
})

/** What happens to a server's content when its loader or game version changes. */
export const ContentChange = Schema.Literals(['keep', 'disableAll', 'disableIncompatible'])
export type ContentChange = typeof ContentChange.Type

const Variant = Schema.Literals(['loader-change', 'game-version-change'])

const Message = UiSchema.TaggedEnum({
	Asked: { variant: Variant },
	ChangedBusy: { busy: Schema.Boolean },
	Picked: { change: ContentChange },
	ClickedReset: {},
	Hid: {},
})

const IncompatibleContentModalEvents = UiSchema.TaggedEnum({
	Picked: { change: ContentChange },
	Reset: {},
	Cancelled: {},
})

/** Asks what to do with a server's content that the new loader or game version may break. */
export const IncompatibleContentModal = Html.component({
	name: 'IncompatibleContentModal',
	props: Schema.Struct({
		/** What changes, or null while it is closed. */
		variant: Schema.NullOr(Variant),
		of: Installed,
	}),
	model: Schema.Struct({
		/** Kept while the window closes. */
		variant: Variant,
		opening: Schema.Number,
		backingUp: Schema.Boolean,
	}),
	message: Message,
	events: IncompatibleContentModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => ({ variant: 'loader-change', opening: 0, backingUp: false }),
	subscriptions: ({ props }) => [
		Subscription.make('variant', props.variant, (variant) =>
			variant === null ? Stream.empty : Stream.make(Message.Asked({ variant })),
		),
	],
	update: {
		Asked: ($, { variant }) => $.set({ variant, opening: $.model.opening + 1, backingUp: false }),
		ChangedBusy: ($, { busy }) => $.evolve({ backingUp: busy }),
		Picked: ($, { change }) => $.emit(IncompatibleContentModalEvents.Picked({ change })),
		ClickedReset: ($) => $.emit(IncompatibleContentModalEvents.Reset()),
		Hid: ($) => $.emit(IncompatibleContentModalEvents.Cancelled()),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const loaderChange = (h.props.variant ?? model.variant) === 'loader-change'
		const disabled = model.backingUp || h.props.variant === null
		return NewModal(h, {
			props: {
				open: h.props.variant !== null,
				header: t(messages.header),
				maxWidth: '548px',
				hasActions: true,
			},
			onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-6').children(
					Admonition(h, {
						type: loaderChange ? 'critical' : 'warning',
						header: t(loaderChange ? messages.loaderTitle : messages.versionTitle),
						children: [
							h.div
								.class('flex flex-col gap-3')
								.children(
									h.span.children(t(loaderChange ? messages.loaderBody : messages.versionBody)),
									loaderChange &&
										h.div.children(
											Button(h, { type: 'colored', color: 'red', disabled })
												.on('click', Message.ClickedReset())
												.children(
													TrashIcon(h).class('size-5').attr('aria-hidden', 'true'),
													t(commonMessages.resetServerButton),
												),
										),
								),
						],
					}),
					InlineBackup(h, {
						key: `backup:${model.opening}`,
						props: {
							of: h.props.of,
							name: loaderChange ? 'Before loader change' : 'Before version change',
							shiftSkips: false,
						},
						onEmit: { Busy: ({ busy }) => Message.ChangedBusy({ busy }) },
					}),
				),
				actions: h.div.class('flex flex-wrap justify-end gap-2').children(
					Button(h)
						.on('click', Message.Hid())
						.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
					loaderChange
						? Button(h, { type: 'colored', color: 'red', disabled })
								.key('change')
								.on('click', Message.Picked({ change: 'disableAll' }))
								.children(
									CircleAlertIcon(h).class('size-5').attr('aria-hidden', 'true'),
									t(messages.changeLoader),
								)
						: [
								Button(h, { disabled })
									.key('disable')
									.on('click', Message.Picked({ change: 'disableIncompatible' }))
									.children(
										PowerOffIcon(h).class('size-5').attr('aria-hidden', 'true'),
										t(messages.disableConflicts),
									),
								Button(h, { type: 'colored', color: 'orange', disabled })
									.key('keep')
									.on('click', Message.Picked({ change: 'keep' }))
									.children(
										CheckIcon(h).class('size-5').attr('aria-hidden', 'true'),
										t(messages.keep),
									),
							],
				),
			},
		})
	},
})
