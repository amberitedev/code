import { Instance } from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { Notifications } from '@amberite/ui/providers/notifications'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import UnlinkIcon from '@modrinth/assets/icons/unlink.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { Command, Component, UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InlineBackup } from '../../installation/InlineBackup.ts'
import { ShareFailed, shareFailedNotification } from '../share-errors.ts'
import { ShareAction } from './ShareAction.ts'

const messages = defineMessages({
	title: {
		id: 'installation-settings.shared-instance.linked-title',
		defaultMessage: 'Linked shared instance',
	},
	unlink: {
		id: 'installation-settings.shared-instance.unlink-button',
		defaultMessage: 'Unlink shared instance',
	},
	unlinking: {
		id: 'installation-settings.shared-instance.unlinking-button',
		defaultMessage: 'Unlinking...',
	},
	description: {
		id: 'installation-settings.shared-instance.unlink-description',
		defaultMessage: 'Disconnect this local instance from future shared updates.',
	},
	header: {
		id: 'installation-settings.unlink-shared-instance.modal.header',
		defaultMessage: 'Unlink shared instance',
	},
	warningHeader: {
		id: 'installation-settings.unlink-shared-instance.modal.admonition-header',
		defaultMessage: 'Unlinking shared instance',
	},
	warningBody: {
		id: 'installation-settings.unlink-shared-instance.modal.admonition-body',
		defaultMessage:
			'This only affects your local instance. Your installed content will stay on this device, and the shared instance and other people using it will not be affected.',
	},
})

const Message = UiSchema.TaggedEnum({
	Opened: {},
	Hid: {},
	ChangedBackup: { busy: Schema.Boolean },
	Confirmed: {},
	Unlinked: {},
	Failed: { error: ShareFailed },
})

/**
 * The Installation tab's way out of a share the user is a member of, with a backup to make first.
 * It draws nothing for any other instance.
 */
export const UnlinkShareNoDeps = Html.component({
	name: 'UnlinkShare',
	props: Schema.Struct({
		instance: Instance,
		/** Something else is changing the instance. */
		busy: Schema.Boolean,
	}),
	model: Schema.Struct({
		open: Schema.Boolean,
		opening: Schema.Number,
		backingUp: Schema.Boolean,
	}),
	message: Message,
	reads: { intl: I18n },
}).make({
	init: () => ({ open: false, opening: 0, backingUp: false }),
	update: {
		Opened: ($) => $.set({ open: true, opening: $.model.opening + 1, backingUp: false }),
		Hid: ($) => $.evolve({ open: false }),
		ChangedBackup: ($, { busy }) => $.evolve({ backingUp: busy }),
		Confirmed: ($) =>
			$.evolve({ open: false }).run(
				ShareAction.make({ instanceId: $.props.instance.id, change: { _tag: 'Unlink' } }).pipe(
					Command.match({
						onSuccess: () => Message.Unlinked(),
						onFailure: (error) => Message.Failed({ error }),
					}),
				),
			),
		Unlinked: ($) => $.model,
		Failed: ($, { error }) => $.send(Notifications, shareFailedNotification($.reads.intl, error)),
	},
	view: (h, model) => {
		const t = h.reads.intl.formatMessage
		const { instance } = h.props
		const unlinking = h.isRunning(ShareAction)
		const busy = h.props.busy || unlinking
		return h.div.class('contents').children(
			instance.sharedInstance?.role === 'member' &&
				h.div.class('flex flex-col gap-2.5').children(
					h.span.class('text-lg font-semibold text-contrast').children(t(messages.title)),
					h.div.children(
						Button(h, { type: 'colored', color: 'orange', disabled: busy })
							.on('click', Message.Opened())
							.children(
								UnlinkIcon(h).class('size-5').attr('aria-hidden', 'true'),
								t(unlinking ? messages.unlinking : messages.unlink),
							),
					),
					h.span.class('text-primary').children(t(messages.description)),
				),
			NewModal(h, {
				key: 'unlink',
				props: {
					open: model.open,
					header: t(messages.header),
					fade: 'warning',
					maxWidth: '500px',
					hasActions: true,
				},
				onEmit: { Hide: () => Message.Hid(), AfterHide: () => undefined },
				slots: {
					body: h.div.class('flex flex-col gap-6').children(
						Admonition(h, {
							type: 'warning',
							header: t(messages.warningHeader),
							body: t(messages.warningBody),
						}).class('shadow-none'),
						InlineBackup(h, {
							key: `backup:${model.opening}`,
							props: {
								of: { _tag: 'Instance', instanceId: instance.id, name: instance.name },
								name: 'Before unlinking shared instance',
								shiftSkips: false,
							},
							onEmit: { Busy: ({ busy }) => Message.ChangedBackup({ busy }) },
						}),
					),
					actions: h.div.class('flex justify-end gap-2').children(
						Button(h, { type: 'outlined' })
							.class('!border')
							.on('click', Message.Hid())
							.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
						Button(h, {
							type: 'colored',
							color: 'orange',
							disabled: busy || model.backingUp,
						})
							.on('click', Message.Confirmed())
							.children(UnlinkIcon(h).attr('aria-hidden', 'true'), t(messages.unlink)),
					),
				},
			}),
		)
	},
})

export const UnlinkShare = UnlinkShareNoDeps.pipe(Component.provide(ShareAction.layer))
