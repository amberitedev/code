import { Instance } from '@amberite/contracts/engine'
import { Admonition } from '@amberite/ui/components/base/Admonition'
import { Button } from '@amberite/ui/components/base/buttons/Button'
import { ScrollFade } from '@amberite/ui/components/base/ScrollFade'
import { NewModal } from '@amberite/ui/components/modal/NewModal'
import { defineMessages } from '@amberite/ui/composables/i18n'
import { I18n } from '@amberite/ui/providers/i18n'
import { commonMessages } from '@amberite/ui/utils/common-messages'
import { formatLoader } from '@amberite/ui/utils/tag-messages'
import TrashIcon from '@modrinth/assets/icons/trash.svg?view'
import XIcon from '@modrinth/assets/icons/x.svg?view'
import * as Schema from 'effect/Schema'
import { UiSchema } from 'effect/ui'
import { Html } from 'effect/ui/html'

import { InstanceIcon } from '../../components/InstanceIcon.ts'

const messages = defineMessages({
	header: { id: 'app.instance.confirm-delete.header', defaultMessage: 'Delete instance' },
	bulkHeader: {
		id: 'app.instance.confirm-delete.bulk-header',
		defaultMessage: 'Delete {count} instances',
	},
	warningHeader: {
		id: 'app.instance.confirm-delete.admonition-header',
		defaultMessage: 'This action cannot be undone',
	},
	warning: {
		id: 'app.instance.confirm-delete.admonition-body',
		defaultMessage:
			'All data for your instance will be permanently deleted, including your worlds, configs, and all installed content.',
	},
	bulkWarning: {
		id: 'app.instance.confirm-delete.bulk-admonition-body',
		defaultMessage:
			'All data for these {count} instances will be permanently deleted, including their worlds, configs, and all installed content.',
	},
	staysShared: {
		id: 'app.instance.confirm-delete.stays-shared',
		defaultMessage:
			'{count, plural, one {Your shared instance stays shared, and your friends keep their copies. To stop sharing it, unpublish it from your library.} other {# of these stay shared, and your friends keep their copies. To stop sharing them, unpublish them from your library.}}',
	},
	instances: {
		id: 'app.instance.confirm-delete.instances-label',
		defaultMessage: '{count, plural, one {Instance} other {Instances ({count})}}',
	},
	delete: { id: 'app.instance.confirm-delete.delete-button', defaultMessage: 'Delete instance' },
	bulkDelete: {
		id: 'app.instance.confirm-delete.bulk-delete-button',
		defaultMessage: 'Delete {count} instances',
	},
})

const Message = UiSchema.TaggedEnum({ ClickedDelete: {}, RequestedHide: {} })

export const DeleteInstanceModalEvents = UiSchema.TaggedEnum({
	/** The user confirmed. The parent deletes the instances and sets `open` false. */
	Confirmed: {},
	Closed: {},
})

/** Asks before one or several instances are deleted from this computer. */
export const DeleteInstanceModal = Html.component({
	name: 'DeleteInstanceModal',
	props: Schema.Struct({ open: Schema.Boolean, instances: Schema.Array(Instance) }),
	model: Schema.Null,
	message: Message,
	events: DeleteInstanceModalEvents,
	reads: { intl: I18n },
}).make({
	init: () => null,
	update: {
		ClickedDelete: ($) => $.emit(DeleteInstanceModalEvents.Confirmed()),
		RequestedHide: ($) => $.emit(DeleteInstanceModalEvents.Closed()),
	},
	view: (h) => {
		const t = h.reads.intl.formatMessage
		const { open, instances } = h.props
		const count = instances.length || 1
		const one = count === 1
		const shared = instances.filter(({ sharedInstance }) => sharedInstance?.role === 'owner').length
		const list = h.div.class('flex flex-col gap-2').children(
			instances.map((instance) =>
				h.div
					.key(instance.id)
					.class(
						'card-surface flex min-w-0 items-center gap-2.5 rounded-[20px] border-transparent bg-surface-2 p-3 shadow-none',
					)
					.children(
						InstanceIcon(h, {
							key: instance.id,
							props: {
								instanceId: instance.id,
								name: '',
								iconPath: instance.iconPath,
								size: '40px',
								class: '!rounded-xl',
								noShadow: true,
							},
						}),
						h.div
							.class('flex min-w-0 flex-col gap-1.5')
							.children(
								h.span
									.class('min-w-0 truncate font-semibold text-contrast')
									.children(instance.name),
								h.span
									.class('truncate text-sm font-medium text-secondary')
									.children(`${formatLoader(t, instance.loader)} ${instance.gameVersion}`),
							),
					),
			),
		)
		return NewModal(h, {
			props: {
				open,
				header: t(one ? messages.header : messages.bulkHeader, { count }),
				fade: 'danger',
				maxWidth: '500px',
				hasActions: true,
			},
			onEmit: { Hide: () => Message.RequestedHide(), AfterHide: () => undefined },
			slots: {
				body: h.div.class('flex flex-col gap-6').children(
					Admonition(h, {
						type: 'critical',
						header: t(messages.warningHeader),
						body: t(one ? messages.warning : messages.bulkWarning, { count }),
					}).class('shadow-none'),
					shared > 0 &&
						Admonition(h, {
							type: 'info',
							body: t(messages.staysShared, { count: shared }),
						}).class('shadow-none'),
					instances.length > 0 &&
						h.div
							.class('flex min-w-0 flex-col gap-2')
							.children(
								h.span
									.class('font-semibold text-contrast')
									.children(t(messages.instances, { count })),
								ScrollFade(h, { content: list, maxHeight: '240px', size: '0.5rem' }),
							),
				),
				actions: h.div.class('flex justify-end gap-2').children(
					Button(h, { type: 'outlined' })
						.on('click', Message.RequestedHide())
						.children(XIcon(h).attr('aria-hidden', 'true'), t(commonMessages.cancelButton)),
					Button(h, { type: 'colored', color: 'red' })
						.on('click', Message.ClickedDelete())
						.children(
							TrashIcon(h).attr('aria-hidden', 'true'),
							t(one ? messages.delete : messages.bulkDelete, { count }),
						),
				),
			},
		})
	},
})
